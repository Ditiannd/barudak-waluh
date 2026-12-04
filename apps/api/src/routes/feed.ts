import {
  CachedFeedDataSchema,
  DiscordFeedMessagesListSchema,
  FeedKeySchema,
  FeedResponseSchema,
  transformFeedMessages,
  type FeedKey,
  type FeedResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { AppError } from '../lib/errors';

/** Cache-Control header required by docs/DESIGN.md section 6.1 for GET /api/feed/:key. */
export const FEED_CACHE_CONTROL = 'public, max-age=30, s-maxage=120';
const FEED_CACHE_TTL_SECONDS = 120;
const SNOWFLAKE_RE = /^\d{17,20}$/;

export interface FetchChannelFeedOptions {
  rawKey: string;
  config: HubConfig;
  db: D1Database | undefined;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Fetches and sanitizes messages for an allow-listed channel feed key (`announcements`, `rules`, `welcome`)
 * via discordFetch() with 120 s D1 caching and 24 h stale-while-error fallback (T-009 / D1).
 */
export async function fetchChannelFeed(options: FetchChannelFeedOptions): Promise<FeedResponse> {
  const parsedKey = FeedKeySchema.safeParse(options.rawKey);
  if (!parsedKey.success) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Feed key not found',
    });
  }
  const key: FeedKey = parsedKey.data;
  const channelId = options.config.channels[key];
  if (!SNOWFLAKE_RE.test(channelId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Feed channel is not configured',
    });
  }

  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Feed service is not configured',
    });
  }

  const limit = Math.max(1, Math.min(options.config.limits.feedItems, 50));
  const fetchLimit = Math.min(limit * 2, 50);
  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `feed:${key}:${channelId}`,
    ttlSeconds: FEED_CACHE_TTL_SECONDS,
    schema: CachedFeedDataSchema,
    fetcher: async () => {
      const result = await discordFetch({
        path: `/channels/${channelId}/messages?limit=${fetchLimit}`,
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
      return { key, items };
    },
  });

  return FeedResponseSchema.parse({
    key: cached.data.key,
    items: cached.data.items,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
