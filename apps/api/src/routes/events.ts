import {
  CachedEventsDataSchema,
  DiscordScheduledEventsListSchema,
  EventsResponseSchema,
  transformScheduledEvents,
  type EventsResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { AppError } from '../lib/errors';

/** Cache-Control header required by docs/DESIGN.md section 6.1 for GET /api/events. */
export const EVENTS_CACHE_CONTROL = 'public, s-maxage=300';
const EVENTS_CACHE_TTL_SECONDS = 300;
const SNOWFLAKE_RE = /^\d{17,20}$/;

export interface FetchScheduledEventsOptions {
  config: HubConfig;
  db: D1Database | undefined;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Fetches active/upcoming Discord guild scheduled events via discordFetch with shared D1 caching
 * (300 s TTL, 24 h stale fallback; docs/DESIGN.md §6.1, docs/BARUDAK-WALUH.md §5).
 */
export async function fetchScheduledEvents(
  options: FetchScheduledEventsOptions,
): Promise<EventsResponse> {
  const guildId = options.config.discord.guildId;
  if (!SNOWFLAKE_RE.test(guildId)) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guild configuration is invalid',
    });
  }

  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Events service is not configured',
    });
  }

  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `events:guild:${guildId}`,
    ttlSeconds: EVENTS_CACHE_TTL_SECONDS,
    schema: CachedEventsDataSchema,
    fetcher: async () => {
      const result = await discordFetch({
        path: `/guilds/${guildId}/scheduled-events?with_user_count=true`,
        auth: 'bot',
        botToken,
        schema: DiscordScheduledEventsListSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });

      return { events: transformScheduledEvents(result.data) };
    },
  });

  return EventsResponseSchema.parse({
    events: cached.data.events,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
