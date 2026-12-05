import { buildDiscordUserAvatarUrl } from './auth';
import { isHiddenBot } from './widget';
import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Booster wall cache TTL (docs/PRD.md BW-30: cache 10 min). */
export const BOOSTERS_CACHE_TTL_SECONDS = 600;
/** Hard cap on wall entries so the cached JSON stays small. */
export const BOOSTERS_MAX_ITEMS = 100;
/** Max guild member pages scanned per refresh (1,000 members per page, ≤ 10 subrequests budget). */
export const BOOSTERS_MAX_MEMBER_PAGES = 3;

/** Guild member item from `GET /guilds/{id}/members` including the boost start date. */
export const DiscordBoosterMemberSchema = z.object({
  user: z
    .object({
      id: z.string().regex(SNOWFLAKE_RE),
      username: z.string().optional(),
      global_name: z.string().nullable().optional(),
      avatar: z.string().nullable().optional(),
      bot: z.boolean().optional(),
    })
    .optional(),
  nick: z.string().nullable().optional(),
  premium_since: z.string().nullable().optional(),
});
export type DiscordBoosterMember = z.infer<typeof DiscordBoosterMemberSchema>;

export const DiscordBoosterMembersListSchema = z.array(DiscordBoosterMemberSchema);

export const BoosterItemSchema = z.object({
  userId: z.string().regex(SNOWFLAKE_RE),
  displayName: z.string().min(1).max(80),
  avatarUrl: z.string().url().nullable(),
  boostingSince: z.string().datetime(),
});
export type BoosterItem = z.infer<typeof BoosterItemSchema>;

export const CachedBoostersDataSchema = z.object({
  boosters: z.array(BoosterItemSchema).max(BOOSTERS_MAX_ITEMS),
  boostCount: z.number().int().nonnegative().nullable(),
});
export type CachedBoostersData = z.infer<typeof CachedBoostersDataSchema>;

export const BoosterPerkSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    en: z.string().trim().min(1).max(120),
  })
  .strict();
export type BoosterPerk = z.infer<typeof BoosterPerkSchema>;

export const BoostersResponseSchema = CachedBoostersDataSchema.extend({
  perks: z.array(BoosterPerkSchema).max(12),
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});
export type BoostersResponse = z.infer<typeof BoostersResponseSchema>;

export interface TransformBoostersOptions {
  /** Members with the `booster_wall` consent granted. Everyone else stays off the wall. */
  optedInUserIds: ReadonlySet<string>;
  hiddenMembers: readonly string[];
  limit?: number | undefined;
}

function toIsoOrNull(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Builds the opt-in booster wall (`BW-30`). Only members who are currently boosting AND
 * granted `booster_wall` appear; bots and hidden-roster bots never do (AGENTS.md §4).
 * Oldest boosters come first, ties broken by user ID for stable output.
 */
export function transformBoosters(
  members: readonly DiscordBoosterMember[],
  options: TransformBoostersOptions,
): BoosterItem[] {
  const items: BoosterItem[] = [];
  for (const member of members) {
    const user = member.user;
    const since = toIsoOrNull(member.premium_since);
    if (!user || !since || user.bot === true || !options.optedInUserIds.has(user.id)) {
      continue;
    }
    const username = user.username ?? user.id;
    const displayName = (member.nick ?? user.global_name ?? username).trim().slice(0, 80);
    if (displayName.length === 0 || isHiddenBot(displayName, options.hiddenMembers)) {
      continue;
    }
    items.push({
      userId: user.id,
      displayName,
      avatarUrl: buildDiscordUserAvatarUrl(user.id, user.avatar),
      boostingSince: since,
    });
  }
  items.sort(
    (a, b) =>
      Date.parse(a.boostingSince) - Date.parse(b.boostingSince) || a.userId.localeCompare(b.userId),
  );
  return items.slice(0, options.limit ?? BOOSTERS_MAX_ITEMS);
}
