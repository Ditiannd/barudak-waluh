import { z } from './zod-setup';
import { normalizeGuestText } from './guest-chat';

/** Suggestion board limits from docs/BARUDAK-WALUH.md §7 (BW-22). */
export const IDEA_TITLE_MAX_CHARS = 80;
export const IDEA_BODY_MAX_CHARS = 500;

export const IDEA_STATUSES = ['new', 'planned', 'doing', 'done', 'declined'] as const;
export const IdeaStatusSchema = z.enum(IDEA_STATUSES);
export type IdeaStatus = z.infer<typeof IdeaStatusSchema>;

const MENTION_NEUTRALIZE_RE = /@(everyone|here)\b/gi;

/** Normalizes suggestion text (NFKC, strips control/bidi chars, neutralizes mass mentions). */
export function sanitizeIdeaText(raw: string, maxChars: number): string {
  return normalizeGuestText(raw)
    .replace(MENTION_NEUTRALIZE_RE, '@\u200B$1')
    .slice(0, maxChars)
    .trim();
}

export const CreateIdeaRequestSchema = z
  .object({
    title: z.string().trim().min(3).max(IDEA_TITLE_MAX_CHARS),
    body: z.string().trim().min(10).max(IDEA_BODY_MAX_CHARS),
  })
  .strict();
export type CreateIdeaRequest = z.infer<typeof CreateIdeaRequestSchema>;

export const StaffUpdateIdeaRequestSchema = z
  .object({
    status: IdeaStatusSchema.optional(),
    mergeIntoId: z.number().int().positive().optional(),
  })
  .strict()
  .refine((v) => v.status !== undefined || v.mergeIntoId !== undefined, {
    message: 'Either status or mergeIntoId must be provided',
  });
export type StaffUpdateIdeaRequest = z.infer<typeof StaffUpdateIdeaRequestSchema>;

export const IdeaItemSchema = z.object({
  id: z.number().int().positive(),
  authorId: z.string().regex(/^\d{17,20}$/),
  title: z.string().min(1).max(IDEA_TITLE_MAX_CHARS),
  body: z.string().min(1).max(IDEA_BODY_MAX_CHARS),
  status: IdeaStatusSchema,
  threadId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable(),
  mergedIntoId: z.number().int().positive().nullable(),
  voteCount: z.number().int().nonnegative(),
  votedByMe: z.boolean(),
  createdAt: z.number().int().positive(),
});
export type IdeaItem = z.infer<typeof IdeaItemSchema>;

export const IdeasListResponseSchema = z.object({
  ideas: z.array(IdeaItemSchema),
});
export type IdeasListResponse = z.infer<typeof IdeasListResponseSchema>;

export const IdeaMutationResponseSchema = z.object({
  ok: z.literal(true),
  idea: IdeaItemSchema,
});
export type IdeaMutationResponse = z.infer<typeof IdeaMutationResponseSchema>;
