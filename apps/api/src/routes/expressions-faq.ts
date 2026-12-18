import {
  CachedExpressionsDataSchema,
  CachedForumFaqDataSchema,
  DiscordActiveThreadsResponseSchema,
  DiscordArchivedThreadsResponseSchema,
  DiscordForumChannelSchema,
  DiscordGuildEmojisListSchema,
  DiscordGuildStickersListSchema,
  DiscordStarterMessageSchema,
  EXPRESSIONS_CACHE_TTL_SECONDS,
  EXPRESSIONS_RATE_LIMIT_PER_MINUTE,
  ExpressionsResponseSchema,
  FORUM_FAQ_CACHE_TTL_SECONDS,
  FORUM_FAQ_MAX_EXCERPT_FETCHES,
  FORUM_FAQ_RATE_LIMIT_PER_MINUTE,
  ForumFaqResponseSchema,
  transformForumFaqThreads,
  transformGuildEmojis,
  transformGuildStickers,
  type DiscordForumTag,
  type DiscordForumThread,
  type ExpressionsResponse,
  type ForumFaqResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { DiscordApiError, RequestBudget, discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

/** Cache-Control header for GET /api/expressions (T-054 / D10). */
export const EXPRESSIONS_CACHE_CONTROL = 'public, s-maxage=600';
/** Cache-Control header for GET /api/forum-faq (T-054 / D6). */
export const FORUM_FAQ_CACHE_CONTROL = 'public, s-maxage=300';

const SNOWFLAKE_RE = /^\d{17,20}$/;

export interface PublicExpressionsFaqRouteOptions {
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

function assertModuleEnabled(config: HubConfig): void {
  if (!config.modules.community && !config.modules.home) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Endpoint not found',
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

async function enforcePublicIpRateLimit(
  options: PublicExpressionsFaqRouteOptions,
  namespace: 'expressions' | 'forum-faq',
  limit: number,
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
  const dailySalt = `${utcDay}:${rawPepper ?? `${namespace}-rate-limit`}`;
  const result = await consumeRateLimit({
    db: options.db,
    namespace,
    identifier: getClientIp(options.request, options.environment),
    salt: dailySalt,
    limit,
    windowSeconds: 60,
    nowSeconds: () => now,
  });

  if (!result.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      detail: { route: `/api/${namespace}`, limit },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests; please wait a moment',
      retryAfter: result.retryAfterSeconds,
    });
  }
}

function getBotToken(env: Record<string, unknown>): string {
  const raw = env.DISCORD_BOT_TOKEN;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * `GET /api/expressions` (`T-054` / `D10`):
 * Returns sanitized guild custom emojis and stickers with official Discord CDN URLs and
 * copyable `:shortcode:` strings. Cached 10 min in D1 with 24 h stale fallback, 60/min/IP.
 */
export async function fetchGuildExpressions(
  options: PublicExpressionsFaqRouteOptions,
): Promise<ExpressionsResponse> {
  assertModuleEnabled(options.config);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await enforcePublicIpRateLimit(options, 'expressions', EXPRESSIONS_RATE_LIMIT_PER_MINUTE, now);

  const guildId = options.config.discord.guildId;
  const botToken = getBotToken(options.env);
  if (!SNOWFLAKE_RE.test(guildId) || !botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Expressions gallery is not configured',
    });
  }

  const cache = createD1Cache({ db: options.db, nowSeconds: () => now });
  const cached = await cache.getOrFetch({
    key: `expressions:guild:${guildId}`,
    ttlSeconds: EXPRESSIONS_CACHE_TTL_SECONDS,
    schema: CachedExpressionsDataSchema,
    fetcher: async () => {
      const budget = new RequestBudget(10);
      const [emojisRes, stickersRes] = await Promise.all([
        discordFetch({
          path: `/guilds/${guildId}/emojis`,
          auth: 'bot',
          botToken,
          schema: DiscordGuildEmojisListSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          budget,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        }),
        discordFetch({
          path: `/guilds/${guildId}/stickers`,
          auth: 'bot',
          botToken,
          schema: DiscordGuildStickersListSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          budget,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        }),
      ]);

      return {
        emojis: transformGuildEmojis(emojisRes.data),
        stickers: transformGuildStickers(stickersRes.data),
      };
    },
  });

  return ExpressionsResponseSchema.parse({
    emojis: cached.data.emojis,
    stickers: cached.data.stickers,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}

async function fetchOptionalArchivedThreads(
  options: PublicExpressionsFaqRouteOptions,
  faqChannelId: string,
  botToken: string,
  budget: RequestBudget,
): Promise<DiscordForumThread[]> {
  try {
    const res = await discordFetch({
      path: `/channels/${faqChannelId}/threads/archived/public?limit=20`,
      auth: 'bot',
      botToken,
      schema: DiscordArchivedThreadsResponseSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return res.data.threads;
  } catch (error) {
    if (error instanceof DiscordApiError && (error.status === 403 || error.status === 404)) {
      return [];
    }
    throw error;
  }
}

async function fetchOptionalForumTags(
  options: PublicExpressionsFaqRouteOptions,
  faqChannelId: string,
  botToken: string,
  budget: RequestBudget,
): Promise<DiscordForumTag[]> {
  if (budget.remaining < 1) {
    return [];
  }
  try {
    const res = await discordFetch({
      path: `/channels/${faqChannelId}`,
      auth: 'bot',
      botToken,
      schema: DiscordForumChannelSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      maxRetries: 0,
      budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return res.data.available_tags;
  } catch {
    return [];
  }
}

async function fetchStarterExcerpts(
  options: PublicExpressionsFaqRouteOptions,
  threadIds: readonly string[],
  botToken: string,
  budget: RequestBudget,
): Promise<Map<string, string>> {
  const starterMap = new Map<string, string>();
  const cap = Math.min(threadIds.length, FORUM_FAQ_MAX_EXCERPT_FETCHES, budget.remaining);

  for (let i = 0; i < cap; i += 1) {
    const threadId = threadIds[i];
    if (!threadId || budget.remaining < 1) {
      break;
    }
    try {
      const msgRes = await discordFetch({
        path: `/channels/${threadId}/messages/${threadId}`,
        auth: 'bot',
        botToken,
        schema: DiscordStarterMessageSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        maxRetries: 0,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      if (msgRes.data.content.trim().length > 0) {
        starterMap.set(threadId, msgRes.data.content);
      }
    } catch {
      // Tolerate deleted/inaccessible starter posts so the rest of the FAQ board still loads.
    }
  }

  return starterMap;
}

/**
 * `GET /api/forum-faq` (`T-054` / `D6`):
 * Lists active and archived public threads from the configured FAQ forum channel with sanitized
 * first-post excerpts. Returns an honest unconfigured state (`configured: false`, zero upstream
 * calls) when `channels.faq` is not set (AGENTS.md R15). Cached 5 min in D1, 60/min/IP.
 */
export async function fetchForumFaq(
  options: PublicExpressionsFaqRouteOptions,
): Promise<ForumFaqResponse> {
  assertModuleEnabled(options.config);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await enforcePublicIpRateLimit(options, 'forum-faq', FORUM_FAQ_RATE_LIMIT_PER_MINUTE, now);

  const faqChannelId = options.config.channels.faq?.trim() ?? '';
  if (!SNOWFLAKE_RE.test(faqChannelId)) {
    return ForumFaqResponseSchema.parse({
      configured: false,
      threads: [],
      availableTags: [],
      updatedAt: new Date(now * 1000).toISOString(),
      stale: false,
    });
  }

  const guildId = options.config.discord.guildId;
  const botToken = getBotToken(options.env);
  if (!SNOWFLAKE_RE.test(guildId) || !botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Forum FAQ service is not configured',
    });
  }

  const cache = createD1Cache({ db: options.db, nowSeconds: () => now });
  const cached = await cache.getOrFetch({
    key: `forum-faq:${guildId}:${faqChannelId}`,
    ttlSeconds: FORUM_FAQ_CACHE_TTL_SECONDS,
    schema: CachedForumFaqDataSchema,
    fetcher: async () => {
      const budget = new RequestBudget(10);
      const activeRes = await discordFetch({
        path: `/guilds/${guildId}/threads/active`,
        auth: 'bot',
        botToken,
        schema: DiscordActiveThreadsResponseSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      const archivedThreads = await fetchOptionalArchivedThreads(
        options,
        faqChannelId,
        botToken,
        budget,
      );
      const availableTags = await fetchOptionalForumTags(options, faqChannelId, botToken, budget);

      const initial = transformForumFaqThreads({
        faqChannelId,
        activeThreads: activeRes.data.threads,
        archivedThreads,
        availableTags,
      });

      const starterMessagesById = await fetchStarterExcerpts(
        options,
        initial.threads.map((t) => t.id),
        botToken,
        budget,
      );

      const enriched = transformForumFaqThreads({
        faqChannelId,
        activeThreads: activeRes.data.threads,
        archivedThreads,
        availableTags,
        starterMessagesById,
      });

      return {
        configured: true,
        threads: enriched.threads,
        availableTags: enriched.availableTags,
      };
    },
  });

  return ForumFaqResponseSchema.parse({
    configured: cached.data.configured,
    threads: cached.data.threads,
    availableTags: cached.data.availableTags,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
