import {
  OwnerPageViewsResponseSchema,
  PAGE_VIEW_MAX_BODY_BYTES,
  PAGE_VIEW_RATE_LIMIT_PER_MINUTE,
  RecordPageViewRequestSchema,
  computeRetentionCutoffDay,
  formatLinkClickDay,
  type HubConfig,
  type OwnerPageViewsResponse,
  type PageViewPathSummary,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const textEncoder = new TextEncoder();

export interface RecordPageViewOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  nowSeconds?: (() => number) | undefined;
}

export interface OwnerPageViewsOptions {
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

function assertSameOrigin(request: Request, siteUrl: string, environment: string): void {
  const origin = request.headers.get('origin');
  const secFetchSite = request.headers.get('sec-fetch-site');

  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }

  if (!origin) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Missing request origin',
    });
  }

  const requestOrigin = new URL(request.url).origin;
  const siteOrigin = new URL(siteUrl).origin;
  const isAllowed =
    environment === 'production'
      ? origin === siteOrigin && origin === requestOrigin
      : origin === requestOrigin || origin === siteOrigin;

  if (!isAllowed) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }
}

async function readBoundedJsonBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json',
    });
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > PAGE_VIEW_MAX_BODY_BYTES) {
      throw new AppError({
        status: 413,
        code: 'BAD_REQUEST',
        message: 'Request body exceeds maximum allowed size',
      });
    }
  }

  const rawText = await request.text();
  if (textEncoder.encode(rawText).byteLength > PAGE_VIEW_MAX_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Request body exceeds maximum allowed size',
    });
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body must be valid JSON',
    });
  }
}

function getClientIp(request: Request, environment: string): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) {
    return cfIp;
  }
  if (environment === 'production') {
    return 'unknown';
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded && forwarded.length > 0 ? forwarded : 'unknown';
}

/**
 * POST /api/metrics/pageview (`BW-18`):
 * Privacy-friendly aggregate page-view counter for allow-listed public paths.
 * Zero cookies set, zero IP addresses stored in `page_views`, same-origin enforced,
 * daily-salted hashed-IP per-minute rate limit.
 */
export async function handleRecordPageView(options: RecordPageViewOptions): Promise<Response> {
  assertSameOrigin(options.request, options.config.site.url, options.environment);

  const rawBody = await readBoundedJsonBody(options.request);
  const parsed = RecordPageViewRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Path is not eligible for page-view counting',
    });
  }

  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Database is unavailable',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const rawPepper =
    typeof options.env.SESSION_PEPPER === 'string' && options.env.SESSION_PEPPER.trim().length > 0
      ? options.env.SESSION_PEPPER.trim()
      : null;

  if (!rawPepper && options.environment === 'production') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit service is not configured',
    });
  }

  const utcDay = new Date(now * 1000).toISOString().slice(0, 10);
  const dailySalt = `${utcDay}:${rawPepper ?? 'pageviews-rate-limit'}`;
  const rateLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'pageviews',
    identifier: getClientIp(options.request, options.environment),
    salt: dailySalt,
    limit: PAGE_VIEW_RATE_LIMIT_PER_MINUTE,
    windowSeconds: 60,
    nowSeconds: () => now,
  });

  if (!rateLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many page-view requests',
      retryAfter: rateLimit.retryAfterSeconds,
    });
  }

  const day = formatLinkClickDay(now, options.config.site.timezone);
  await options.db
    .prepare(
      `INSERT INTO page_views (day, path, views)
       VALUES (?1, ?2, 1)
       ON CONFLICT (day, path) DO UPDATE SET views = views + 1`,
    )
    .bind(day, parsed.data.path)
    .run();

  return new Response(null, {
    status: 204,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * GET /api/owner/pageviews (`BW-18`):
 * Owner-only aggregate 7-day and 30-day page-view summary by allow-listed public path.
 */
export async function handleGetOwnerPageViews(
  options: OwnerPageViewsOptions,
): Promise<OwnerPageViewsResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await requireAuthorizedUser({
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

  const cutoff7d = computeRetentionCutoffDay(now, options.config.site.timezone, 6);
  const cutoff30d = computeRetentionCutoffDay(now, options.config.site.timezone, 29);

  const result = await options.db
    .prepare(
      `SELECT
         path,
         SUM(CASE WHEN day >= ?1 THEN views ELSE 0 END) AS views_7d,
         SUM(views) AS views_30d
       FROM page_views
       WHERE day >= ?2
       GROUP BY path
       ORDER BY views_30d DESC, path ASC`,
    )
    .bind(cutoff7d, cutoff30d)
    .all<{ path: string; views_7d: number; views_30d: number }>();

  let total7d = 0;
  let total30d = 0;
  const paths: PageViewPathSummary[] = [];

  for (const row of result.results ?? []) {
    const views7d = Number(row.views_7d ?? 0);
    const views30d = Number(row.views_30d ?? 0);
    total7d += views7d;
    total30d += views30d;
    paths.push({
      path: row.path as PageViewPathSummary['path'],
      views7d,
      views30d,
    });
  }

  return OwnerPageViewsResponseSchema.parse({
    total7d,
    total30d,
    paths,
  });
}

/** Deletes aggregate `page_views` rows older than the 90-day retention cutoff. */
export async function purgeExpiredPageViews(db: D1Database, cutoffDay: string): Promise<number> {
  const result = await db.prepare('DELETE FROM page_views WHERE day < ?1').bind(cutoffDay).run();
  return result.meta.changes ?? 0;
}
