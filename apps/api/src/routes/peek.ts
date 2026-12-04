import {
  CachedPeekDataSchema,
  DiscordFeedMessagesListSchema,
  PEEK_MAX_ITEMS,
  PeekResponseSchema,
  transformPeekMessages,
  type HubConfig,
  type PeekResponse,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { AppError } from '../lib/errors';

/** Cache-Control header required by docs/DESIGN.md section 6.2 for GET /api/peek. */
export const PEEK_CACHE_CONTROL = 'public, s-maxage=30';
const PEEK_CACHE_TTL_SECONDS = 30;
const PEEK_FETCH_LIMIT = 40;
const SNOWFLAKE_RE = /^\d{17,20}$/;

export interface FetchChatPeekOptions {
  config: HubConfig;
  db: D1Database | undefined;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

async function loadOptedInPeekUsers(db: D1Database | undefined): Promise<Set<string>> {
  const optedIn = new Set<string>();
  if (!db) {
    return optedIn;
  }
  const rows = await db
    .prepare("SELECT user_id FROM consents WHERE scope = 'peek_messages'")
    .all<{ user_id: string }>();
  for (const row of rows.results) {
    if (typeof row.user_id === 'string' && SNOWFLAKE_RE.test(row.user_id)) {
      optedIn.add(row.user_id);
    }
  }
  return optedIn;
}

/**
 * Fetches Intip obrolan (`BW-05`) messages from `config.channels.peek` via `discordFetch({ auth: 'bot' })`
 * with 30 s D1 caching, 24 h stale fallback, 60 s publication delay, and strict `peek_messages` consent filtering.
 */
export async function fetchChatPeek(options: FetchChatPeekOptions): Promise<PeekResponse> {
  const channelId = options.config.channels.peek;
  if (!SNOWFLAKE_RE.test(channelId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Chat peek channel is not configured',
    });
  }

  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Chat peek service is not configured',
    });
  }

  const nowFn = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const cache = createD1Cache({
    db: options.db,
    nowSeconds: nowFn,
  });

  const cached = await cache.getOrFetch({
    key: `peek:${channelId}`,
    ttlSeconds: PEEK_CACHE_TTL_SECONDS,
    schema: CachedPeekDataSchema,
    fetcher: async () => {
      const [result, optedInUserIds] = await Promise.all([
        discordFetch({
          path: `/channels/${channelId}/messages?limit=${PEEK_FETCH_LIMIT}`,
          auth: 'bot',
          botToken,
          schema: DiscordFeedMessagesListSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        }),
        loadOptedInPeekUsers(options.db),
      ]);

      return transformPeekMessages(result.data, {
        optedInUserIds,
        hiddenMembers: options.config.discord.hiddenMembers,
        nowSeconds: nowFn(),
        limit: PEEK_MAX_ITEMS,
      });
    },
  });

  return PeekResponseSchema.parse({
    bubbles: cached.data.bubbles,
    recentCount10m: cached.data.recentCount10m,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
