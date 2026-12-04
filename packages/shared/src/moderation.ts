import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Supported Discord moderation actions (T-028 / H2, docs/BARUDAK-WALUH.md §6). */
export const MODERATION_ACTIONS = ['timeout', 'kick', 'ban', 'unban'] as const;
export const ModerationActionSchema = z.enum(MODERATION_ACTIONS);
export type ModerationAction = z.infer<typeof ModerationActionSchema>;

/** Discord timeout duration bounds: 1 minute to 28 days (docs/FACTS.md #51). */
export const MIN_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 28 * 24 * 60 * 60;
/** Discord ban message deletion window: 0 to 7 days (docs/FACTS.md #51). */
export const MAX_BAN_DELETE_MESSAGE_SECONDS = 7 * 24 * 60 * 60;
export const MOD_REASON_MIN_CHARS = 3;
export const MOD_REASON_MAX_CHARS = 300;

/** Strips control/bidi characters and bounds moderation reason text cleanly. */
export function sanitizeModReason(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const ModerationActionRequestSchema = z
  .object({
    targetUserId: z.string().regex(SNOWFLAKE_RE),
    action: ModerationActionSchema,
    reason: z
      .string()
      .transform(sanitizeModReason)
      .pipe(z.string().min(MOD_REASON_MIN_CHARS).max(MOD_REASON_MAX_CHARS)),
    durationSeconds: z.number().int().min(MIN_TIMEOUT_SECONDS).max(MAX_TIMEOUT_SECONDS).optional(),
    deleteMessageSeconds: z.number().int().min(0).max(MAX_BAN_DELETE_MESSAGE_SECONDS).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.action === 'timeout' && data.durationSeconds === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['durationSeconds'],
        message: 'durationSeconds is required for timeout actions',
      });
    }
  });

export type ModerationActionRequest = z.infer<typeof ModerationActionRequestSchema>;

export const ModerationActionRecordSchema = z.object({
  id: z.number().int().positive(),
  actorId: z.string().regex(SNOWFLAKE_RE),
  targetId: z.string().regex(SNOWFLAKE_RE),
  action: ModerationActionSchema,
  reason: z.string().min(1),
  createdAt: z.string().datetime(),
});

export type ModerationActionRecord = z.infer<typeof ModerationActionRecordSchema>;

export const ModerationActionResponseSchema = z.object({
  ok: z.literal(true),
  record: ModerationActionRecordSchema,
});

export type ModerationActionResponse = z.infer<typeof ModerationActionResponseSchema>;

export const ModerationActionsListResponseSchema = z.object({
  actions: z.array(ModerationActionRecordSchema),
});

export type ModerationActionsListResponse = z.infer<typeof ModerationActionsListResponseSchema>;
