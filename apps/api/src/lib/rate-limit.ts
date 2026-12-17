import { AppError } from './errors';

const textEncoder = new TextEncoder();

/** Computes a non-reversible SHA-256 hex digest so raw IP addresses are never stored in D1. */
export async function hashRateLimitIdentifier(
  rawIdentifier: string,
  salt: string,
): Promise<string> {
  const input = textEncoder.encode(`${salt}:${rawIdentifier}`);
  const digest = await crypto.subtle.digest('SHA-256', input);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface RateLimitOptions {
  db: D1Database | undefined;
  namespace: string;
  identifier: string;
  salt: string;
  limit: number;
  windowSeconds: number;
  nowSeconds?: (() => number) | undefined;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  retryAfterSeconds: number;
}

interface RateLimitRow {
  count: number;
  window_start: number;
  expires_at: number;
}

/**
 * Atomically increments a hashed-identifier rate-limit bucket in D1.
 * Fails closed with 503 if D1 is unavailable so rate limits cannot be bypassed (R12).
 */
export async function consumeRateLimit(options: RateLimitOptions): Promise<RateLimitResult> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit store is unavailable',
      retryAfter: 10,
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const expiresAt = now + options.windowSeconds;
  const hashedId = await hashRateLimitIdentifier(options.identifier, options.salt);
  const bucketKey = `${options.namespace}:${hashedId}`;

  let row: RateLimitRow | null;
  try {
    row = await options.db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, window_start, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = CASE
             WHEN rate_limits.expires_at <= excluded.window_start THEN 1
             ELSE rate_limits.count + 1
           END,
           window_start = CASE
             WHEN rate_limits.expires_at <= excluded.window_start THEN excluded.window_start
             ELSE rate_limits.window_start
           END,
           expires_at = CASE
             WHEN rate_limits.expires_at <= excluded.window_start THEN excluded.expires_at
             ELSE rate_limits.expires_at
           END
         RETURNING count, window_start, expires_at`,
      )
      .bind(bucketKey, now, expiresAt)
      .first<RateLimitRow>();
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit store is unavailable',
      retryAfter: 10,
    });
  }

  if (!row) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit store is unavailable',
      retryAfter: 10,
    });
  }

  const allowed = row.count <= options.limit;
  const remaining = Math.max(0, options.limit - row.count);
  const retryAfterSeconds = allowed ? 0 : Math.max(1, row.expires_at - now);
  return { allowed, count: row.count, remaining, retryAfterSeconds };
}

/**
 * Reads the current state of a rate-limit bucket without incrementing it, allowing
 * expensive upload pipelines to reject exhausted daily quotas up front while only
 * charging the daily bucket after payload validation and image processing succeed.
 */
export async function peekRateLimit(options: RateLimitOptions): Promise<RateLimitResult> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit store is unavailable',
      retryAfter: 10,
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const hashedId = await hashRateLimitIdentifier(options.identifier, options.salt);
  const bucketKey = `${options.namespace}:${hashedId}`;

  let row: RateLimitRow | null;
  try {
    row = await options.db
      .prepare('SELECT count, window_start, expires_at FROM rate_limits WHERE bucket_key = ?1')
      .bind(bucketKey)
      .first<RateLimitRow>();
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit store is unavailable',
      retryAfter: 10,
    });
  }

  if (!row || row.expires_at <= now) {
    return {
      allowed: true,
      count: 0,
      remaining: options.limit,
      retryAfterSeconds: 0,
    };
  }

  const allowed = row.count < options.limit;
  const remaining = Math.max(0, options.limit - row.count);
  const retryAfterSeconds = allowed ? 0 : Math.max(1, row.expires_at - now);
  return { allowed, count: row.count, remaining, retryAfterSeconds };
}

/** Deletes expired rate-limit buckets to keep D1 storage compact. */
export async function purgeExpiredRateLimits(
  db: D1Database,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const result = await db
    .prepare('DELETE FROM rate_limits WHERE expires_at <= ?')
    .bind(nowSeconds)
    .run();
  return result.meta.changes ?? 0;
}
