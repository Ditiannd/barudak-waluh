import {
  CachedSiteContentDataSchema,
  MAX_FORM_BODY_BYTES,
  OwnerSiteContentResponseSchema,
  PublicSiteContentResponseSchema,
  PutSiteContentRequestSchema,
  PutSiteContentResponseSchema,
  SITE_CONTENT_CACHE_TTL_SECONDS,
  SITE_CONTENT_HISTORY_LIMIT,
  SITE_CONTENT_MAX_CHARS,
  SiteContentKeySchema,
  SiteContentLocaleSchema,
  sanitizeSiteContentText,
  type CachedSiteContentData,
  type HubConfig,
  type OwnerSiteContentResponse,
  type PublicSiteContentResponse,
  type PutSiteContentResponse,
  type SiteContentKey,
  type SiteContentLocale,
  type SiteContentOverridesMap,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { createD1Cache } from '../cache/d1-cache';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const textEncoder = new TextEncoder();
const OWNER_CONTENT_READ_LIMIT_PER_MIN = 30;
const OWNER_CONTENT_WRITE_LIMIT_PER_MIN = 20;

export const SITE_CONTENT_CACHE_CONTROL = `public, s-maxage=${SITE_CONTENT_CACHE_TTL_SECONDS}`;

export function siteContentCacheKey(locale: SiteContentLocale): string {
  return `site_content:${locale}`;
}

export interface SiteContentRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface SiteContentRow {
  key: string;
  locale: string;
  value: string;
  updated_by: string;
  updated_at: number;
}

interface SiteContentHistoryRow {
  id: number;
  key: string;
  locale: string;
  value: string;
  previous_value: string | null;
  updated_by: string;
  updated_at: number;
}

function minuteSalt(env: Record<string, unknown>): string {
  return typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
}

async function readBoundedJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json',
    });
  }
  const raw = await request.text();
  if (textEncoder.encode(raw).byteLength > MAX_FORM_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Request body exceeds maximum allowed size',
    });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body must be valid JSON',
    });
  }
}

/**
 * GET /api/content?locale=id|en (`TB-012` / `BW-14`):
 * Public allow-listed plain-text website overrides cached for 5 minutes (`s-maxage=300` + D1 cache).
 */
export async function handleGetPublicSiteContent(options: {
  request: Request;
  config: HubConfig;
  db: D1Database | undefined;
  nowSeconds?: (() => number) | undefined;
}): Promise<PublicSiteContentResponse> {
  if (!options.config.modules.home) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Home module is disabled',
    });
  }
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }

  const url = new URL(options.request.url);
  const rawLocale = url.searchParams.get('locale') ?? options.config.site.defaultLocale;
  const parsedLocale = SiteContentLocaleSchema.safeParse(rawLocale);
  if (!parsedLocale.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid locale parameter' });
  }
  const locale = parsedLocale.data;
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const db = options.db;

  const cache = createD1Cache({ db, nowSeconds: () => now });
  const result = await cache.getOrFetch<CachedSiteContentData>({
    key: siteContentCacheKey(locale),
    ttlSeconds: SITE_CONTENT_CACHE_TTL_SECONDS,
    schema: CachedSiteContentDataSchema,
    fetcher: async () => {
      const rows = await db
        .prepare('SELECT key, value FROM site_content WHERE locale = ?1')
        .bind(locale)
        .all<{ key: string; value: string }>();

      const entries: SiteContentOverridesMap = {};
      for (const row of rows.results ?? []) {
        const keyCheck = SiteContentKeySchema.safeParse(row.key);
        if (
          keyCheck.success &&
          row.value.length > 0 &&
          row.value.length <= SITE_CONTENT_MAX_CHARS
        ) {
          entries[keyCheck.data] = row.value;
        }
      }
      return {
        locale,
        entries,
        updatedAt: new Date(now * 1000).toISOString(),
      };
    },
  });

  return PublicSiteContentResponseSchema.parse({
    locale: result.data.locale,
    entries: result.data.entries,
    updatedAt: result.updatedAt,
    stale: result.stale,
  });
}

/**
 * GET /api/owner/content (`TB-012` / `BW-14`):
 * Owner-only view of all active `site_content` overrides plus recent edit history.
 */
export async function handleGetOwnerSiteContent(
  options: SiteContentRouteOptions,
): Promise<OwnerSiteContentResponse> {
  if (!options.config.modules.dashboard) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Dashboard module is disabled',
    });
  }
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'owner',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'owner_content_read',
    identifier: actor.id,
    salt: minuteSalt(options.env),
    limit: OWNER_CONTENT_READ_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: actor.id,
      detail: { route: 'GET /api/owner/content' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const [entriesRes, historyRes] = await Promise.all([
    options.db
      .prepare(
        'SELECT key, locale, value, updated_by, updated_at FROM site_content ORDER BY key ASC, locale ASC',
      )
      .all<SiteContentRow>(),
    options.db
      .prepare(
        `SELECT id, key, locale, value, previous_value, updated_by, updated_at
         FROM site_content_history
         ORDER BY updated_at DESC, id DESC
         LIMIT ?1`,
      )
      .bind(SITE_CONTENT_HISTORY_LIMIT)
      .all<SiteContentHistoryRow>(),
  ]);

  const entries = (entriesRes.results ?? [])
    .filter(
      (r) =>
        SiteContentKeySchema.safeParse(r.key).success &&
        SiteContentLocaleSchema.safeParse(r.locale).success,
    )
    .map((r) => ({
      key: r.key as SiteContentKey,
      locale: r.locale as SiteContentLocale,
      value: r.value,
      updatedBy: r.updated_by,
      updatedAt: new Date(r.updated_at * 1000).toISOString(),
    }));

  const history = (historyRes.results ?? [])
    .filter(
      (r) =>
        SiteContentKeySchema.safeParse(r.key).success &&
        SiteContentLocaleSchema.safeParse(r.locale).success,
    )
    .map((r) => ({
      id: r.id,
      key: r.key as SiteContentKey,
      locale: r.locale as SiteContentLocale,
      value: r.value,
      previousValue: r.previous_value ?? null,
      updatedBy: r.updated_by,
      updatedAt: new Date(r.updated_at * 1000).toISOString(),
    }));

  return OwnerSiteContentResponseSchema.parse({ entries, history });
}

/**
 * PUT /api/owner/content/:key (`TB-012` / `BW-14`, `DESIGN.md` §6.2):
 * Owner-only plain-text website edit with CSRF, fresh-login check (< 30 min),
 * per-user rate limit, append-only history, immediate D1 cache invalidation, and `audit_log`.
 */
export async function handlePutOwnerSiteContent(
  options: SiteContentRouteOptions & { rawKey: string },
): Promise<PutSiteContentResponse> {
  if (!options.config.modules.dashboard) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Dashboard module is disabled',
    });
  }
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }

  const parsedKey = SiteContentKeySchema.safeParse(options.rawKey);
  if (!parsedKey.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Unknown website content key',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'owner',
    requireCsrf: true,
    requireFreshLogin: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'owner_content_write',
    identifier: actor.id,
    salt: minuteSalt(options.env),
    limit: OWNER_CONTENT_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: actor.id,
      detail: { route: 'PUT /api/owner/content/:key' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many website text edits; try again shortly',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsedBody = PutSiteContentRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsedBody.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid website content payload',
    });
  }

  const sanitized = sanitizeSiteContentText(parsedBody.data.value, SITE_CONTENT_MAX_CHARS);
  if (sanitized === null) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Website text exceeds maximum length or contains disallowed placeholder markers',
    });
  }

  const key = parsedKey.data;
  const locale = parsedBody.data.locale;
  const existing = await options.db
    .prepare('SELECT value FROM site_content WHERE key = ?1 AND locale = ?2')
    .bind(key, locale)
    .first<{ value: string }>();
  const previousValue = existing?.value ?? null;
  const isReset = sanitized === '';

  const statements: D1PreparedStatement[] = [];
  if (isReset) {
    statements.push(
      options.db
        .prepare('DELETE FROM site_content WHERE key = ?1 AND locale = ?2')
        .bind(key, locale),
    );
  } else {
    statements.push(
      options.db
        .prepare(
          `INSERT INTO site_content (key, locale, value, updated_by, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(key, locale) DO UPDATE SET
             value = excluded.value,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`,
        )
        .bind(key, locale, sanitized, actor.id, now),
    );
  }

  statements.push(
    options.db
      .prepare(
        `INSERT INTO site_content_history (key, locale, value, previous_value, updated_by, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(key, locale, sanitized, previousValue, actor.id, now),
    options.db
      .prepare('DELETE FROM cache_entries WHERE key = ?1')
      .bind(siteContentCacheKey(locale)),
  );

  await options.db.batch(statements);

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: 'site_content_updated',
    target: `${key}:${locale}`,
    detail: {
      key,
      locale,
      reset: isReset,
      length: sanitized.length,
    },
    nowSeconds: () => now,
  });

  return PutSiteContentResponseSchema.parse({
    ok: true,
    key,
    locale,
    value: sanitized,
    reset: isReset,
    updatedAt: new Date(now * 1000).toISOString(),
  });
}
