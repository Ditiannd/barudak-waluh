import {
  CachedStatusDataSchema,
  DiscordInviteResponseSchema,
  StatusResponseSchema,
  buildInviteStatusData,
  extractInviteCode,
  type HubConfig,
  type StatusResponse,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { AppError } from '../lib/errors';

/** Cache-Control header required by docs/DESIGN.md section 6.1 for GET /api/status. */
export const STATUS_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300';
const STATUS_CACHE_TTL_SECONDS = 60;

export interface FetchInviteStatusOptions {
  config: HubConfig;
  db: D1Database | undefined;
  appVersion: string;
  botToken?: string | null | undefined;
  fetchFn?: typeof fetch | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Fetches Discord invite stats via discordFetch with shared D1 caching (60 s TTL, 24 h stale fallback).
 * Computes `humans = max(0, approximate_member_count - botCount)` so bots are excluded from people counts.
 */
export async function fetchInviteStatus(
  options: FetchInviteStatusOptions,
): Promise<StatusResponse> {
  const inviteCode = extractInviteCode(options.config.discord.inviteUrl);
  if (!inviteCode) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Invite configuration is invalid',
    });
  }

  const cache = createD1Cache({
    db: options.db,
    nowSeconds: options.nowSeconds,
  });

  const cached = await cache.getOrFetch({
    key: `status:invite:${inviteCode}`,
    ttlSeconds: STATUS_CACHE_TTL_SECONDS,
    schema: CachedStatusDataSchema,
    fetcher: async () => {
      const botToken = options.botToken?.trim() || undefined;
      const result = await discordFetch({
        path: `/invites/${inviteCode}?with_counts=true`,
        auth: botToken ? 'bot' : 'none',
        botToken,
        schema: DiscordInviteResponseSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
      });

      return buildInviteStatusData(result.data, {
        fallbackGuildId: options.config.discord.guildId,
        fallbackSiteName: options.config.site.name,
        inviteUrl: options.config.discord.inviteUrl,
        botCount: options.config.discord.botCount,
      });
    },
  });

  return StatusResponseSchema.parse({
    ...cached.data,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
