import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Queue item kinds and statuses (docs/BARUDAK-WALUH.md §6 & §7, BW-11, BW-34). */
export const QUEUE_KINDS = ['report', 'appeal', 'ticket'] as const;
export const QueueKindSchema = z.enum(QUEUE_KINDS);
export type QueueKind = z.infer<typeof QueueKindSchema>;

export const QUEUE_STATUSES = ['new', 'working', 'done'] as const;
export const QueueStatusSchema = z.enum(QUEUE_STATUSES);
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

export const QUEUE_BODY_MIN_CHARS = 10;
export const QUEUE_BODY_MAX_CHARS = 1000;
/** Public staff note cap from docs/BARUDAK-WALUH.md §7 (BW-34). */
export const PUBLIC_NOTE_MAX_CHARS = 300;

/** Strips control/bidi characters and normalizes queue body / note text. */
export function sanitizeQueueText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const CreateAppealRequestSchema = z
  .object({
    body: z
      .string()
      .transform(sanitizeQueueText)
      .pipe(z.string().min(QUEUE_BODY_MIN_CHARS).max(QUEUE_BODY_MAX_CHARS)),
  })
  .strict();

export type CreateAppealRequest = z.infer<typeof CreateAppealRequestSchema>;

export const CreateReportRequestSchema = z
  .object({
    kind: z.enum(['report', 'ticket']).default('report'),
    targetUserId: z.string().regex(SNOWFLAKE_RE).optional(),
    body: z
      .string()
      .transform(sanitizeQueueText)
      .pipe(z.string().min(QUEUE_BODY_MIN_CHARS).max(QUEUE_BODY_MAX_CHARS)),
  })
  .strict();

export type CreateReportRequest = z.infer<typeof CreateReportRequestSchema>;

export const UpdateQueueItemRequestSchema = z
  .object({
    status: QueueStatusSchema.optional(),
    assigneeId: z.string().regex(SNOWFLAKE_RE).nullable().optional(),
    publicNote: z
      .string()
      .transform(sanitizeQueueText)
      .pipe(z.string().max(PUBLIC_NOTE_MAX_CHARS))
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.status !== undefined || val.assigneeId !== undefined || val.publicNote !== undefined,
    { message: 'At least one field (status, assigneeId, or publicNote) must be provided' },
  );

export type UpdateQueueItemRequest = z.infer<typeof UpdateQueueItemRequestSchema>;

/** Member-visible report/appeal status row (BW-34: never exposes internal staff notes or assignee). */
export const MyReportItemSchema = z.object({
  id: z.number().int().positive(),
  kind: QueueKindSchema,
  status: QueueStatusSchema,
  publicNote: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type MyReportItem = z.infer<typeof MyReportItemSchema>;

export const MyReportsResponseSchema = z.object({
  items: z.array(MyReportItemSchema),
});

export type MyReportsResponse = z.infer<typeof MyReportsResponseSchema>;

/** Full staff queue item view (BW-11). */
export const StaffQueueItemSchema = z.object({
  id: z.number().int().positive(),
  kind: QueueKindSchema,
  reporterId: z.string().regex(SNOWFLAKE_RE),
  targetId: z.string().regex(SNOWFLAKE_RE).nullable(),
  status: QueueStatusSchema,
  assigneeId: z.string().regex(SNOWFLAKE_RE).nullable(),
  body: z.string().min(1),
  publicNote: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type StaffQueueItem = z.infer<typeof StaffQueueItemSchema>;

export const StaffQueueListResponseSchema = z.object({
  items: z.array(StaffQueueItemSchema),
});

export type StaffQueueListResponse = z.infer<typeof StaffQueueListResponseSchema>;
