import { z } from './zod-setup';
import { normalizeGuestText } from './guest-chat';
import { getZonedClockParts } from './scheduler';

/** Member of the week rules (docs/BARUDAK-WALUH.md §7 / BW-21). */
export const MOTW_REASON_MAX_CHARS = 140;
export const MOTW_MIN_MEMBER_DAYS = 7;

const SNOWFLAKE_RE = /^\d{17,20}$/;
const MENTION_NEUTRALIZE_RE = /@(everyone|here)\b/gi;

/** Normalizes nomination reason (NFKC, strips controls/bidi, neutralizes mass mentions). */
export function sanitizeMotwReason(raw: string): string {
  return normalizeGuestText(raw)
    .replace(MENTION_NEUTRALIZE_RE, '@\u200B$1')
    .slice(0, MOTW_REASON_MAX_CHARS)
    .trim();
}

/**
 * Returns the Monday `YYYY-MM-DD` week key and whether nominations/voting are open
 * (Monday=1 through Saturday=6 open; Sunday=0 closed for announcement) in `timezone`.
 */
export function getMotwWeekInfo(
  nowSeconds: number,
  timezone: string,
): { week: string; votingOpen: boolean; weekday: number } {
  const parts = getZonedClockParts(nowSeconds, timezone);
  // Distance back to Monday (Sun=0 -> 6 days back, Mon=1 -> 0, Tue=2 -> 1, ..., Sat=6 -> 5).
  const daysSinceMonday = parts.weekday === 0 ? 6 : parts.weekday - 1;
  const mondaySeconds = nowSeconds - daysSinceMonday * 86_400;
  const mondayParts = getZonedClockParts(mondaySeconds, timezone);
  return {
    week: mondayParts.day,
    votingOpen: parts.weekday >= 1 && parts.weekday <= 6,
    weekday: parts.weekday,
  };
}

export interface MotwCandidateTally {
  nomineeId: string;
  votes: number;
  earliestNominationAt: number;
}

/**
 * Picks the winning nominee: highest vote count wins; ties break by earliest first nomination
 * (`docs/BARUDAK-WALUH.md` §7). Returns `null` if there are no candidates.
 */
export function pickMotwWinner(candidates: readonly MotwCandidateTally[]): string | null {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort((a, b) => {
    if (b.votes !== a.votes) {
      return b.votes - a.votes;
    }
    if (a.earliestNominationAt !== b.earliestNominationAt) {
      return a.earliestNominationAt - b.earliestNominationAt;
    }
    return a.nomineeId.localeCompare(b.nomineeId);
  });
  return sorted[0]?.nomineeId ?? null;
}

export const MotwNominateRequestSchema = z
  .object({
    nomineeId: z.string().regex(SNOWFLAKE_RE, 'Nominee ID must be a Discord snowflake'),
    reason: z.string().trim().min(5).max(MOTW_REASON_MAX_CHARS),
  })
  .strict();
export type MotwNominateRequest = z.infer<typeof MotwNominateRequestSchema>;

export const MotwVoteRequestSchema = z
  .object({
    nomineeId: z.string().regex(SNOWFLAKE_RE, 'Nominee ID must be a Discord snowflake'),
  })
  .strict();
export type MotwVoteRequest = z.infer<typeof MotwVoteRequestSchema>;

export const MotwOwnerAnnounceRequestSchema = z
  .object({
    winnerUserId: z.string().regex(SNOWFLAKE_RE).optional(),
  })
  .strict();
export type MotwOwnerAnnounceRequest = z.infer<typeof MotwOwnerAnnounceRequestSchema>;

export const MotwNomineeItemSchema = z.object({
  nomineeId: z.string().regex(SNOWFLAKE_RE),
  reason: z.string().min(1).max(MOTW_REASON_MAX_CHARS),
  nominationCount: z.number().int().positive(),
  /** Strictly `null` until the week's winner is announced (`BW-21`). */
  voteCount: z.number().int().nonnegative().nullable(),
});
export type MotwNomineeItem = z.infer<typeof MotwNomineeItemSchema>;

export const MotwWinnerSchema = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  userId: z.string().regex(SNOWFLAKE_RE),
  announcedAt: z.number().int().positive(),
});
export type MotwWinner = z.infer<typeof MotwWinnerSchema>;

export const MotwStateResponseSchema = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  votingOpen: z.boolean(),
  announced: z.boolean(),
  winner: MotwWinnerSchema.nullable(),
  nominees: z.array(MotwNomineeItemSchema),
  myNomination: z.string().regex(SNOWFLAKE_RE).nullable(),
  myVote: z.string().regex(SNOWFLAKE_RE).nullable(),
});
export type MotwStateResponse = z.infer<typeof MotwStateResponseSchema>;
