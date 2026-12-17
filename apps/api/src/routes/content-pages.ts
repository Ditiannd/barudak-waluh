import {
  CONTENT_PAGE_CACHE_TTL_SECONDS,
  CONTENT_PAGE_RATE_LIMIT_PER_MINUTE,
  CachedContentPageDataSchema,
  ContentPageResponseSchema,
  DiscordFeedMessagesListSchema,
  resolveContentPageBySlug,
  transformFeedMessages,
  type ContentPageResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

/** Cache-Control header required by docs/DESIGN.md §6.1 for GET /api/pages/:slug. */
export const CONTENT_PAGE_CACHE_CONTROL = 'public, max-age=30, s-maxage=120';

export interface FetchContentPageOptions {
  request: Request;
  rawSlug: string;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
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

async function enforceContentPageRateLimit(
  options: FetchContentPageOptions,
  now: number,
): Promise<void> {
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
  const dailySalt = `${utcDay}:${rawPepper ?? 'content-pages-rate-limit'}`;
  const rateLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'content-pages',
    identifier: getClientIp(options.request, options.environment),
    salt: dailySalt,
    limit: CONTENT_PAGE_RATE_LIMIT_PER_MINUTE,
    windowSeconds: 60,
    nowSeconds: () => now,
  });

  if (!rateLimit.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      detail: { route: '/api/pages/:slug', retryAfter: rateLimit.retryAfterSeconds },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rateLimit.retryAfterSeconds,
    });
  }
}

/**
 * Fetches and sanitizes messages for a strictly allow-listed content page slug (`T-022` / `D2`).
 * Enforces 60/min/IP rate limiting, filters hidden bots, sanitizes Discord markdown through
 * `transformFeedMessages()` (zero raw HTML, R6), and caches 120 s in D1 with 24 h stale fallback.
 */
export async function fetchContentPage(
  options: FetchContentPageOptions,
): Promise<ContentPageResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await enforceContentPageRateLimit(options, now);

  const page = resolveContentPageBySlug(options.config, options.rawSlug);
  if (!page) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Content page not found',
    });
  }

  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Content page service is not configured',
    });
  }

  const limit = Math.max(1, Math.min(options.config.limits.feedItems, 50));
  const fetchLimit = Math.min(limit * 2, 50);
  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `content-page:${page.slug}:${page.channelId}`,
    ttlSeconds: CONTENT_PAGE_CACHE_TTL_SECONDS,
    schema: CachedContentPageDataSchema,
    fetcher: async () => {
      const result = await discordFetch({
        path: `/channels/${page.channelId}/messages?limit=${fetchLimit}`,
        auth: 'bot',
        botToken,
        schema: DiscordFeedMessagesListSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });

      const items = transformFeedMessages(result.data, {
        hiddenMembers: options.config.discord.hiddenMembers,
        limit,
      });
      return { slug: page.slug, items };
    },
  });

  return ContentPageResponseSchema.parse({
    slug: cached.data.slug,
    items: cached.data.items,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
