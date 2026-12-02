import { z } from 'zod';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const INVITE_CODE_RE = /^[A-Za-z0-9-]{2,64}$/;
const DISCORD_ASSET_HASH_RE = /^[A-Za-z0-9_]{2,128}$/;

/** Allowed Discord invite hosts when extracting an invite code from config. */
const ALLOWED_INVITE_HOSTS = new Set(['discord.gg', 'discord.com', 'discordapp.com']);

/** Zod schema for the guild subset returned by Discord's invite lookup endpoint. */
export const DiscordInviteGuildSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  banner: z.string().nullable().optional(),
  premium_subscription_count: z.number().int().nonnegative().nullable().optional(),
});

/** Zod schema for Discord GET /api/v10/invites/{code}?with_counts=true. */
export const DiscordInviteResponseSchema = z.object({
  code: z.string().regex(INVITE_CODE_RE),
  approximate_member_count: z.number().int().nonnegative().optional(),
  approximate_presence_count: z.number().int().nonnegative().optional(),
  guild: DiscordInviteGuildSchema.optional(),
});

export type DiscordInviteResponse = z.infer<typeof DiscordInviteResponseSchema>;

/** Cached status payload stored in D1 before attaching updatedAt and stale flags. */
export const CachedStatusDataSchema = z.object({
  guild: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().nullable(),
    iconUrl: z.string().url().nullable(),
    bannerUrl: z.string().url().nullable(),
    boostCount: z.number().int().nonnegative().nullable(),
  }),
  counts: z.object({
    members: z.number().int().nonnegative().nullable(),
    online: z.number().int().nonnegative().nullable(),
    humans: z.number().int().nonnegative().nullable(),
  }),
  voice: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      position: z.number().int().nonnegative(),
      members: z.array(
        z.object({
          name: z.string(),
          avatarUrl: z.string().url().nullable(),
        }),
      ),
    }),
  ),
  inviteUrl: z.string().url().nullable(),
});

export type CachedStatusData = z.infer<typeof CachedStatusDataSchema>;

/** Public GET /api/status response schema (docs/DESIGN.md section 6). */
export const StatusResponseSchema = CachedStatusDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});

export type StatusResponse = z.infer<typeof StatusResponseSchema>;

/** Safely extracts and validates a Discord invite code from a public invite URL. */
export function extractInviteCode(inviteUrl: string): string | null {
  const trimmed = inviteUrl.trim();
  if (trimmed.includes('..') || trimmed.includes('\\')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      !ALLOWED_INVITE_HOSTS.has(parsed.hostname) ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      return null;
    }
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
    const code =
      parsed.hostname === 'discord.gg'
        ? segments.length === 1
          ? segments[0]
          : undefined
        : segments.length === 2 && segments[0] === 'invite'
          ? segments[1]
          : undefined;
    if (!code || !INVITE_CODE_RE.test(code)) {
      return null;
    }
    return code;
  } catch {
    return null;
  }
}

/** Builds a safe Discord CDN URL for a guild icon or banner hash. */
export function buildGuildAssetUrl(
  kind: 'icons' | 'banners',
  guildId: string,
  hash: string | null | undefined,
): string | null {
  if (!SNOWFLAKE_RE.test(guildId) || !hash || !DISCORD_ASSET_HASH_RE.test(hash)) {
    return null;
  }
  const extension = hash.startsWith('a_') ? 'gif' : 'png';
  const size = kind === 'icons' ? 128 : 600;
  return `https://cdn.discordapp.com/${kind}/${guildId}/${hash}.${extension}?size=${size}`;
}

export interface BuildInviteStatusOptions {
  fallbackGuildId: string;
  fallbackSiteName: string;
  inviteUrl: string;
  botCount: number;
}

/**
 * Converts a validated Discord invite payload into the cached status structure.
 * Computes `humans = max(0, approximate_member_count - botCount)` so bots are never counted as people.
 */
export function buildInviteStatusData(
  invite: DiscordInviteResponse,
  options: BuildInviteStatusOptions,
): CachedStatusData {
  const guildId = invite.guild?.id ?? options.fallbackGuildId;
  const guildName = invite.guild?.name ?? options.fallbackSiteName;
  const members = invite.approximate_member_count ?? null;
  const online = invite.approximate_presence_count ?? null;
  const safeBotCount = Math.max(0, Math.trunc(options.botCount));
  const humans = members !== null ? Math.max(0, members - safeBotCount) : null;

  return {
    guild: {
      id: guildId,
      name: guildName,
      description: invite.guild?.description ?? null,
      iconUrl: buildGuildAssetUrl('icons', guildId, invite.guild?.icon),
      bannerUrl: buildGuildAssetUrl('banners', guildId, invite.guild?.banner),
      boostCount: invite.guild?.premium_subscription_count ?? null,
    },
    counts: {
      members,
      online,
      humans,
    },
    voice: [],
    inviteUrl: options.inviteUrl,
  };
}
