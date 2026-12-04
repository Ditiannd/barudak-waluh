import { z } from './zod-setup';
import { normalizeGuestText } from './guest-chat';

/** Giveaway and poll limits from docs/BARUDAK-WALUH.md §7 (BW-24). */
export const GIVEAWAY_TITLE_MAX_CHARS = 100;
export const GIVEAWAY_OPTION_MAX_CHARS = 60;
export const GIVEAWAY_MIN_DURATION_SECONDS = 5 * 60;
export const GIVEAWAY_MAX_DURATION_SECONDS = 14 * 24 * 60 * 60;
export const GIVEAWAY_MIN_WINNERS = 1;
export const GIVEAWAY_MAX_WINNERS = 5;
export const GIVEAWAY_RETENTION_SECONDS = 90 * 24 * 60 * 60;

const SNOWFLAKE_RE = /^\d{17,20}$/;
const MENTION_NEUTRALIZE_RE = /@(everyone|here)\b/gi;

export const GIVEAWAY_KINDS = ['giveaway', 'poll'] as const;
export const GiveawayKindSchema = z.enum(GIVEAWAY_KINDS);
export type GiveawayKind = z.infer<typeof GiveawayKindSchema>;

export const GIVEAWAY_STATUSES = ['open', 'closed'] as const;
export const GiveawayStatusSchema = z.enum(GIVEAWAY_STATUSES);
export type GiveawayStatus = z.infer<typeof GiveawayStatusSchema>;

/** Normalizes giveaway/poll text (NFKC, strips controls/bidi, neutralizes mass mentions). */
export function sanitizeGiveawayText(raw: string, maxChars: number): string {
  return normalizeGuestText(raw)
    .replace(MENTION_NEUTRALIZE_RE, '@\u200B$1')
    .slice(0, maxChars)
    .trim();
}

/**
 * Unbiased cryptographic uniform integer in `[0, maxExclusive)` using `crypto.getRandomValues`
 * with rejection sampling (never `Math.random()`, per `docs/BARUDAK-WALUH.md` §7).
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError('maxExclusive must be a positive integer');
  }
  if (maxExclusive === 1) {
    return 0;
  }
  const range = 0x1_0000_0000;
  const limit = range - (range % maxExclusive);
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0] ?? 0;
    if (val < limit) {
      return val % maxExclusive;
    }
  }
}

/**
 * Cryptographically selects up to `winnerCount` unique winners from `entrants`
 * using partial Fisher–Yates shuffle with `cryptoRandomInt`.
 */
export function drawCryptographicWinners(
  entrants: readonly string[],
  winnerCount: number,
  randomIntFn: (maxExclusive: number) => number = cryptoRandomInt,
): string[] {
  const unique = Array.from(new Set(entrants));
  const count = Math.min(unique.length, Math.max(0, Math.floor(winnerCount)));
  for (let i = 0; i < count; i++) {
    const j = i + randomIntFn(unique.length - i);
    const tmp = unique[i];
    const swap = unique[j];
    if (tmp !== undefined && swap !== undefined) {
      unique[i] = swap;
      unique[j] = tmp;
    }
  }
  return unique.slice(0, count);
}

export const CreateGiveawayRequestSchema = z
  .object({
    kind: GiveawayKindSchema,
    title: z.string().trim().min(3).max(GIVEAWAY_TITLE_MAX_CHARS),
    durationSeconds: z
      .number()
      .int()
      .min(GIVEAWAY_MIN_DURATION_SECONDS)
      .max(GIVEAWAY_MAX_DURATION_SECONDS),
    winners: z.number().int().min(GIVEAWAY_MIN_WINNERS).max(GIVEAWAY_MAX_WINNERS).optional(),
    options: z
      .array(z.string().trim().min(1).max(GIVEAWAY_OPTION_MAX_CHARS))
      .min(2)
      .max(5)
      .optional(),
    requiredRoleId: z.string().regex(SNOWFLAKE_RE).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === 'poll' && (!val.options || val.options.length < 2)) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Polls require between 2 and 5 options',
      });
    }
  });
export type CreateGiveawayRequest = z.infer<typeof CreateGiveawayRequestSchema>;

export const EnterGiveawayRequestSchema = z
  .object({
    choice: z.string().trim().min(1).max(GIVEAWAY_OPTION_MAX_CHARS).optional(),
  })
  .strict();
export type EnterGiveawayRequest = z.infer<typeof EnterGiveawayRequestSchema>;

export const GiveawayDrawRecordSchema = z.object({
  entrantCount: z.number().int().nonnegative(),
  winners: z.array(z.string().regex(SNOWFLAKE_RE)),
  drawnAt: z.number().int().positive(),
  rerolled: z.boolean(),
});
export type GiveawayDrawRecord = z.infer<typeof GiveawayDrawRecordSchema>;

export const GiveawayItemSchema = z.object({
  id: z.number().int().positive(),
  kind: GiveawayKindSchema,
  title: z.string().min(1).max(GIVEAWAY_TITLE_MAX_CHARS),
  options: z.array(z.string()).nullable(),
  optionCounts: z.record(z.string(), z.number().int().nonnegative()).nullable(),
  winners: z.number().int().min(GIVEAWAY_MIN_WINNERS).max(GIVEAWAY_MAX_WINNERS).nullable(),
  requiredRoleId: z.string().regex(SNOWFLAKE_RE).nullable(),
  endsAt: z.number().int().positive(),
  status: GiveawayStatusSchema,
  entrantCount: z.number().int().nonnegative(),
  enteredByMe: z.boolean(),
  myChoice: z.string().nullable(),
  drawResult: GiveawayDrawRecordSchema.nullable(),
  createdBy: z.string().regex(SNOWFLAKE_RE),
  createdAt: z.number().int().positive(),
});
export type GiveawayItem = z.infer<typeof GiveawayItemSchema>;

export const GiveawaysListResponseSchema = z.object({
  items: z.array(GiveawayItemSchema),
});
export type GiveawaysListResponse = z.infer<typeof GiveawaysListResponseSchema>;

export const GiveawayMutationResponseSchema = z.object({
  ok: z.literal(true),
  item: GiveawayItemSchema,
});
export type GiveawayMutationResponse = z.infer<typeof GiveawayMutationResponseSchema>;

/** Builds Discord message Action Row button(s) for a giveaway (`giveaway:enter:<id>`) or poll (`poll:vote:<id>:<idx>`). */
export function buildGiveawayDiscordComponents(
  id: number,
  kind: GiveawayKind,
  options?: readonly string[] | null,
) {
  if (kind === 'giveaway') {
    return [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 3,
            label: 'Ikut giveaway',
            custom_id: `giveaway:enter:${id}`,
          },
        ],
      },
    ];
  }
  const safeOptions = (options ?? []).slice(0, 5);
  return [
    {
      type: 1,
      components: safeOptions.map((opt, idx) => ({
        type: 2,
        style: 1,
        label: opt.slice(0, 80),
        custom_id: `poll:vote:${id}:${idx}`,
      })),
    },
  ];
}
