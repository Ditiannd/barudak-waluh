import {
  BOOSTERS_CACHE_TTL_SECONDS,
  BOOSTERS_MAX_MEMBER_PAGES,
  BoostersResponseSchema,
  CachedBoostersDataSchema,
  DiscordBoosterMembersListSchema,
  transformBoosters,
  type BoostersResponse,
  type DiscordBoosterMember,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { AppError } from '../lib/errors';
import { fetchInviteStatus } from './status';

/** Cache-Control header required by docs/DESIGN.md section 6.3 for GET /api/boosters. */
export const BOOSTERS_CACHE_CONTROL = 'public, s-maxage=600';
const MEMBERS_PAGE_SIZE = 1000;
const SNOWFLAKE_RE = /^\d{17,20}$/;

/** D1 cache key holding the opted-in wall. Deleted when a member revokes `booster_wall`. */
export function boostersCacheKey(guildId: string): string {
  return `boosters:guild:${guildId}`;
}

export interface FetchBoostersOptions {
  config: HubConfig;
  db: D1Database | undefined;
  botToken: string | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

async function loadOptedInBoosterUsers(db: D1Database | undefined): Promise<Set<string>> {
  const optedIn = new Set<string>();
  if (!db) {
    return optedIn;
  }
  const rows = await db
    .prepare("SELECT user_id FROM consents WHERE scope = 'booster_wall'")
    .all<{ user_id: string }>();
  for (const row of rows.results ?? []) {
    if (typeof row.user_id === 'string' && SNOWFLAKE_RE.test(row.user_id)) {
      optedIn.add(row.user_id);
    }
  }
  return optedIn;
}

async function listGuildMembers(options: {
  config: HubConfig;
  botToken: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<DiscordBoosterMember[]> {
  const members: DiscordBoosterMember[] = [];
  let after: string | null = null;
  for (let page = 0; page < BOOSTERS_MAX_MEMBER_PAGES; page += 1) {
    const query: string = after
      ? `limit=${MEMBERS_PAGE_SIZE}&after=${after}`
      : `limit=${MEMBERS_PAGE_SIZE}`;
    const res = await discordFetch({
      path: `/guilds/${options.config.discord.guildId}/members?${query}`,
      auth: 'bot',
      botToken: options.botToken,
      schema: DiscordBoosterMembersListSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    members.push(...res.data);
    const lastId: string | undefined = res.data[res.data.length - 1]?.user?.id;
    if (res.data.length < MEMBERS_PAGE_SIZE || !lastId) {
      break;
    }
    after = lastId;
  }
  return members;
}

async function readBoostCount(options: FetchBoostersOptions): Promise<number | null> {
  try {
    const status = await fetchInviteStatus({
      config: options.config,
      db: options.db,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      nowSeconds: options.nowSeconds,
    });
    return status.guild.boostCount;
  } catch {
    // The boost count is optional; the wall must keep working when the invite lookup is down.
    return null;
  }
}

/**
 * Builds `GET /api/boosters` (`BW-30`): the perks table from config, the server boost count
 * from the cached invite lookup, and the opt-in booster wall (`booster_wall` consent, bots
 * excluded). Cached 10 minutes in D1 with a 24 h stale fallback.
 */
export async function fetchBoosters(options: FetchBoostersOptions): Promise<BoostersResponse> {
  if (!options.config.modules.community) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Community module is disabled' });
  }
  const guildId = options.config.discord.guildId;
  const botToken = options.botToken?.trim();
  if (!SNOWFLAKE_RE.test(guildId) || !botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Booster wall is not configured',
    });
  }

  const cache = createD1Cache({ db: options.db, nowSeconds: options.nowSeconds });
  const cached = await cache.getOrFetch({
    key: boostersCacheKey(guildId),
    ttlSeconds: BOOSTERS_CACHE_TTL_SECONDS,
    schema: CachedBoostersDataSchema,
    fetcher: async () => {
      const [members, optedInUserIds, boostCount] = await Promise.all([
        listGuildMembers({
          config: options.config,
          botToken,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        }),
        loadOptedInBoosterUsers(options.db),
        readBoostCount(options),
      ]);
      return {
        boosters: transformBoosters(members, {
          optedInUserIds,
          hiddenMembers: options.config.discord.hiddenMembers,
        }),
        boostCount,
      };
    },
  });

  return BoostersResponseSchema.parse({
    boosters: cached.data.boosters,
    boostCount: cached.data.boostCount,
    perks: options.config.boosters?.perks ?? [],
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
