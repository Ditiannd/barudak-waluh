import { DiscordApiError, type SchemaParser } from '../discord/client';

const DEFAULT_MAX_STALE_SECONDS = 86_400; // 24 hours (docs/DESIGN.md section 8 & 13)
const DEFAULT_RETRY_AFTER_SECONDS = 30;

/** Raised when upstream fails and no usable stale cache entry (<= 24 h) exists. */
export class CacheUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'UNAVAILABLE' as const;
  readonly retryAfter: number;

  constructor(message: string, retryAfter: number = DEFAULT_RETRY_AFTER_SECONDS) {
    super(message);
    this.name = 'CacheUnavailableError';
    this.retryAfter = Math.max(1, Math.ceil(retryAfter));
  }
}

export interface CachedReadResult<T> {
  data: T;
  stale: boolean;
  updatedAt: string;
  source: 'cache' | 'upstream' | 'stale';
}

export interface D1CacheOptions {
  db: D1Database | undefined;
  maxStaleSeconds?: number | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface GetOrFetchOptions<T> {
  key: string;
  ttlSeconds: number;
  schema: SchemaParser<T>;
  fetcher: () => Promise<T>;
}

interface CacheRow {
  value: string;
  fetched_at: number;
  ttl_seconds: number;
}

interface ParsedRow<T> {
  data: T;
  fetchedAt: number;
  ttlSeconds: number;
}

async function readCacheRow<T>(
  db: D1Database | undefined,
  key: string,
  schema: SchemaParser<T>,
): Promise<ParsedRow<T> | undefined> {
  if (!db) {
    return undefined;
  }
  try {
    const row = await db
      .prepare('SELECT value, fetched_at, ttl_seconds FROM cache_entries WHERE key = ?')
      .bind(key)
      .first<CacheRow>();
    if (!row) {
      return undefined;
    }
    const decoded: unknown = JSON.parse(row.value);
    const parsed = schema.safeParse(decoded);
    if (!parsed.success) {
      return undefined;
    }
    return {
      data: parsed.data,
      fetchedAt: row.fetched_at,
      ttlSeconds: row.ttl_seconds,
    };
  } catch {
    return undefined;
  }
}

async function writeCacheRow(
  db: D1Database | undefined,
  key: string,
  value: unknown,
  fetchedAt: number,
  ttlSeconds: number,
): Promise<void> {
  if (!db) {
    return;
  }
  try {
    await db
      .prepare(
        `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           fetched_at = excluded.fetched_at,
           ttl_seconds = excluded.ttl_seconds`,
      )
      .bind(key, JSON.stringify(value), fetchedAt, ttlSeconds)
      .run();
  } catch {
    // Tolerate transient D1 write failure so fresh upstream data can still be served.
  }
}

function extractRetryAfter(error: unknown): number {
  if (error instanceof DiscordApiError && error.retryAfter !== undefined) {
    return error.retryAfter;
  }
  return DEFAULT_RETRY_AFTER_SECONDS;
}

export interface SharedD1Cache {
  getOrFetch<T>(options: GetOrFetchOptions<T>): Promise<CachedReadResult<T>>;
}

/**
 * Creates a request-scoped D1 cache wrapper with in-instance single-flight deduplication.
 * Keeping single-flight scoped per instance avoids cross-request I/O promise leaks in workerd,
 * while D1 (`cache_entries`) provides the shared cache across Workers isolates.
 */
export function createD1Cache(config: D1CacheOptions): SharedD1Cache {
  const maxStaleSeconds = config.maxStaleSeconds ?? DEFAULT_MAX_STALE_SECONDS;
  const nowSeconds = config.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const inFlight = new Map<string, Promise<CachedReadResult<unknown>>>();

  async function runFetchAndPersist<T>(
    options: GetOrFetchOptions<T>,
    staleCandidate: ParsedRow<T> | undefined,
  ): Promise<CachedReadResult<T>> {
    try {
      const rawData = await options.fetcher();
      const validated = options.schema.safeParse(rawData);
      if (!validated.success) {
        throw new Error('Upstream payload failed cache schema validation');
      }
      const fetchedAt = nowSeconds();
      await writeCacheRow(config.db, options.key, validated.data, fetchedAt, options.ttlSeconds);
      return {
        data: validated.data,
        stale: false,
        updatedAt: new Date(fetchedAt * 1000).toISOString(),
        source: 'upstream',
      };
    } catch (error) {
      const currentNow = nowSeconds();
      if (staleCandidate && currentNow - staleCandidate.fetchedAt <= maxStaleSeconds) {
        return {
          data: staleCandidate.data,
          stale: true,
          updatedAt: new Date(staleCandidate.fetchedAt * 1000).toISOString(),
          source: 'stale',
        };
      }
      throw new CacheUnavailableError(
        'Upstream data is temporarily unavailable',
        extractRetryAfter(error),
      );
    }
  }

  return {
    async getOrFetch<T>(options: GetOrFetchOptions<T>): Promise<CachedReadResult<T>> {
      const cached = await readCacheRow(config.db, options.key, options.schema);
      const currentNow = nowSeconds();

      if (cached && currentNow - cached.fetchedAt < cached.ttlSeconds) {
        return {
          data: cached.data,
          stale: false,
          updatedAt: new Date(cached.fetchedAt * 1000).toISOString(),
          source: 'cache',
        };
      }

      const existing = inFlight.get(options.key);
      if (existing) {
        return (await existing) as CachedReadResult<T>;
      }

      const task = runFetchAndPersist(options, cached).finally(() => {
        inFlight.delete(options.key);
      });
      inFlight.set(options.key, task as Promise<CachedReadResult<unknown>>);
      return await task;
    },
  };
}

/** Deletes cache entries older than maxStaleSeconds (default 24 h retention, docs/DESIGN.md §7). */
export async function purgeExpiredCache(
  db: D1Database,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  maxStaleSeconds: number = DEFAULT_MAX_STALE_SECONDS,
): Promise<number> {
  const cutoff = nowSeconds - maxStaleSeconds;
  const result = await db
    .prepare('DELETE FROM cache_entries WHERE fetched_at < ?')
    .bind(cutoff)
    .run();
  return result.meta.changes ?? 0;
}
