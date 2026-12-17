import { z } from './zod-setup';

/**
 * Allow-listed public paths eligible for aggregate page-view counting (BW-18).
 * Never tracks `/dashboard`, `/api`, `/auth`, `/tokens`, or arbitrary query strings.
 */
export const PUBLIC_COUNTER_PATHS = [
  '/',
  '/en',
  '/privacy',
  '/terms',
  '/cookies',
  '/accessibility',
  '/contact',
  '/en/privacy',
  '/en/terms',
  '/en/cookies',
  '/en/accessibility',
  '/en/contact',
] as const;

export const PublicCounterPathSchema = z.enum(PUBLIC_COUNTER_PATHS);
export type PublicCounterPath = z.infer<typeof PublicCounterPathSchema>;

/** Retention window in days for aggregate `page_views` rows (pruned by midnight scheduler). */
export const PAGE_VIEW_RETENTION_DAYS = 90;

/** Lightweight per-IP per-minute rate limit for `POST /api/metrics/pageview`. */
export const PAGE_VIEW_RATE_LIMIT_PER_MINUTE = 30;

/** Maximum JSON body size for `POST /api/metrics/pageview`. */
export const PAGE_VIEW_MAX_BODY_BYTES = 1024;

export const RecordPageViewRequestSchema = z
  .object({
    path: PublicCounterPathSchema,
  })
  .strict();

export type RecordPageViewRequest = z.infer<typeof RecordPageViewRequestSchema>;

export const PageViewPathSummarySchema = z.object({
  path: PublicCounterPathSchema,
  views7d: z.number().int().nonnegative(),
  views30d: z.number().int().nonnegative(),
});

export type PageViewPathSummary = z.infer<typeof PageViewPathSummarySchema>;

export const OwnerPageViewsResponseSchema = z.object({
  total7d: z.number().int().nonnegative(),
  total30d: z.number().int().nonnegative(),
  paths: z.array(PageViewPathSummarySchema),
});

export type OwnerPageViewsResponse = z.infer<typeof OwnerPageViewsResponseSchema>;

/**
 * Normalizes a pathname (stripping a single trailing slash on non-root paths) and validates it
 * against `PUBLIC_COUNTER_PATHS`. Rejects query strings, fragments, and non-allow-listed paths.
 */
export function normalizeCounterPath(rawPath: string): PublicCounterPath | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 64) {
    return null;
  }
  if (rawPath.includes('?') || rawPath.includes('#')) {
    return null;
  }
  const normalized = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
  const parsed = PublicCounterPathSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}
