import { z } from 'zod';

/** Discord snowflake epoch (2015-01-01T00:00:00.000Z in ms). */
const DISCORD_EPOCH_MS = 1_420_070_400_000n;
const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Raid alert trigger reasons (TB-023 / BW-33). */
export const RAID_TRIGGER_REASONS = ['join_spike', 'young_accounts'] as const;
export const RaidTriggerReasonSchema = z.enum(RAID_TRIGGER_REASONS);
export type RaidTriggerReason = z.infer<typeof RaidTriggerReasonSchema>;

/** Allowed staff lockdown actions (all undoable and audited). */
export const RAID_LOCKDOWN_ACTIONS = [
  'close_guest_chat',
  'reopen_guest_chat',
  'raise_verification',
  'restore_verification',
] as const;
export const RaidLockdownActionSchema = z.enum(RAID_LOCKDOWN_ACTIONS);
export type RaidLockdownAction = z.infer<typeof RaidLockdownActionSchema>;

/** Minimal Discord guild member payload returned by GET /guilds/{id}/members. */
export const DiscordGuildMemberListItemSchema = z.object({
  user: z
    .object({
      id: z.string().regex(SNOWFLAKE_RE),
      bot: z.boolean().optional(),
    })
    .optional(),
  joined_at: z.string().min(1),
});
export type DiscordGuildMemberListItem = z.infer<typeof DiscordGuildMemberListItemSchema>;

export const DiscordGuildMembersListSchema = z.array(DiscordGuildMemberListItemSchema);

/** Minimal Discord guild payload for reading/restoring verification_level. */
export const DiscordGuildVerificationSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  verification_level: z.number().int().min(0).max(4),
});
export type DiscordGuildVerification = z.infer<typeof DiscordGuildVerificationSchema>;

export interface RaidThresholdConfig {
  joinsInWindow: number;
  windowMinutes: number;
  youngAccountDays: number;
  youngAccountCount: number;
}

export const CachedRaidSnapshotSchema = z.object({
  checkedAt: z.number().int().nonnegative(),
  recentJoins: z.number().int().nonnegative(),
  youngAccounts: z.number().int().nonnegative(),
  alertActive: z.boolean(),
  reasons: z.array(RaidTriggerReasonSchema),
});
export type CachedRaidSnapshot = z.infer<typeof CachedRaidSnapshotSchema>;

export const RaidLastActionSchema = z.object({
  action: z.string().min(1).max(64),
  previousValue: z.string().max(64),
  newValue: z.string().max(64),
  reason: z.string().max(512),
  actorId: z.string().min(1).max(32),
  createdAt: z.number().int().nonnegative(),
});
export type RaidLastAction = z.infer<typeof RaidLastActionSchema>;

export const RaidStateResponseSchema = z.object({
  status: z.enum(['normal', 'alert', 'unavailable']),
  checkedAt: z.number().int().nonnegative().nullable(),
  recentJoins: z.number().int().nonnegative(),
  youngAccounts: z.number().int().nonnegative(),
  windowMinutes: z.number().int().positive(),
  thresholds: z.object({
    joinsInWindow: z.number().int().positive(),
    youngAccountDays: z.number().int().positive(),
    youngAccountCount: z.number().int().positive(),
  }),
  reasons: z.array(RaidTriggerReasonSchema),
  guestChatClosed: z.boolean(),
  verificationLevelChangeEnabled: z.boolean(),
  lastAction: RaidLastActionSchema.nullable(),
});
export type RaidStateResponse = z.infer<typeof RaidStateResponseSchema>;

export const RaidLockdownRequestSchema = z
  .object({
    action: RaidLockdownActionSchema,
    reason: z.string().trim().min(5).max(512),
    targetVerificationLevel: z.number().int().min(0).max(4).optional(),
  })
  .strict();
export type RaidLockdownRequest = z.infer<typeof RaidLockdownRequestSchema>;

export const RaidLockdownResponseSchema = z.object({
  action: RaidLockdownActionSchema,
  previousValue: z.string(),
  newValue: z.string(),
  guestChatClosed: z.boolean(),
  verificationLevel: z.number().int().min(0).max(4).nullable(),
  manualStepsRequired: z.boolean(),
  auditLogged: z.literal(true),
});
export type RaidLockdownResponse = z.infer<typeof RaidLockdownResponseSchema>;

/**
 * Extracts account creation time (Unix seconds) from a Discord snowflake string
 * using BigInt so IDs are never coerced to JS numbers (AGENTS.md R5).
 */
export function snowflakeCreatedAtSeconds(snowflake: string): number | null {
  if (!SNOWFLAKE_RE.test(snowflake)) {
    return null;
  }
  const ms = (BigInt(snowflake) >> 22n) + DISCORD_EPOCH_MS;
  return Math.floor(Number(ms) / 1000);
}

/**
 * Pure raid detector (TB-023 / BW-33): counts recent human joins within `windowMinutes`
 * and how many of those joins are accounts younger than `youngAccountDays`.
 * Bots (`user.bot === true`) are always excluded per AGENTS.md section 4.
 */
export function evaluateRaidSnapshot(
  members: readonly DiscordGuildMemberListItem[],
  thresholds: RaidThresholdConfig,
  nowSeconds: number,
): CachedRaidSnapshot {
  const windowCutoff = nowSeconds - thresholds.windowMinutes * 60;
  const youngAccountMaxAge = thresholds.youngAccountDays * 86_400;

  let recentJoins = 0;
  let youngAccounts = 0;

  for (const member of members) {
    if (!member.user || member.user.bot === true) {
      continue;
    }
    const joinedAtMs = Date.parse(member.joined_at);
    if (!Number.isFinite(joinedAtMs)) {
      continue;
    }
    const joinedAtSec = Math.floor(joinedAtMs / 1000);
    if (joinedAtSec < windowCutoff || joinedAtSec > nowSeconds + 60) {
      continue;
    }
    recentJoins += 1;

    const createdAtSec = snowflakeCreatedAtSeconds(member.user.id);
    if (createdAtSec !== null && nowSeconds - createdAtSec < youngAccountMaxAge) {
      youngAccounts += 1;
    }
  }

  const reasons: RaidTriggerReason[] = [];
  if (recentJoins >= thresholds.joinsInWindow) {
    reasons.push('join_spike');
  }
  if (youngAccounts >= thresholds.youngAccountCount) {
    reasons.push('young_accounts');
  }

  return {
    checkedAt: nowSeconds,
    recentJoins,
    youngAccounts,
    alertActive: reasons.length > 0,
    reasons,
  };
}
