import { z } from './zod-setup';
import { DEFAULT_PROFANITY_LIST, normalizeGuestText } from './guest-chat';

/** Mabar finder limits from docs/PRD.md §7.2 (BW-20) and docs/BARUDAK-WALUH.md §7. */
export const LFG_GAME_MAX_CHARS = 40;
export const LFG_NOTE_MAX_CHARS = 140;
export const LFG_MIN_SLOTS = 2;
export const LFG_MAX_SLOTS = 10;
export const LFG_MAX_OPEN_PER_MEMBER = 3;
export const LFG_CREATE_COOLDOWN_SECONDS = 300;
export const LFG_MAX_AHEAD_SECONDS = 24 * 60 * 60;
export const LFG_AUTO_CLOSE_AFTER_START_SECONDS = 2 * 60 * 60;
export const LFG_RETENTION_SECONDS = 90 * 24 * 60 * 60;

const URL_OR_LINK_RE =
  /(?:https?:\/\/|www\.|discord\.gg\/|discord(?:app)?\.com\/invite\/|t\.me\/|(?:^|[\s(])[a-z0-9-]{2,}\.(?:com|net|org|gg|io|id|xyz|app|me|ly|co|tv|cc)(?:\/|\b))/i;
const MENTION_SYNTAX_RE = /@(?:everyone|here)\b|<[@#][!&]?\d+>/i;
const PROFANITY_RE = new RegExp(
  `\\b(?:${DEFAULT_PROFANITY_LIST.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'i',
);

export type LfgTextValidationResult =
  | { ok: true; value: string }
  | {
      ok: false;
      reason: 'empty' | 'too_long' | 'contains_link' | 'contains_mention' | 'profanity';
    };

/**
 * Normalizes and validates Mabar finder text (`game` or `note`):
 * NFKC normalization, strips controls/bidi, blocks links, mentions, and profanity.
 */
export function validateLfgText(
  raw: string,
  maxChars: number,
  options: { allowEmpty?: boolean } = {},
): LfgTextValidationResult {
  const normalized = normalizeGuestText(raw);
  if (normalized.length === 0) {
    return options.allowEmpty ? { ok: true, value: '' } : { ok: false, reason: 'empty' };
  }
  if (normalized.length > maxChars) {
    return { ok: false, reason: 'too_long' };
  }
  if (URL_OR_LINK_RE.test(normalized)) {
    return { ok: false, reason: 'contains_link' };
  }
  if (MENTION_SYNTAX_RE.test(normalized)) {
    return { ok: false, reason: 'contains_mention' };
  }
  if (PROFANITY_RE.test(normalized)) {
    return { ok: false, reason: 'profanity' };
  }
  return { ok: true, value: normalized };
}

export const LfgPostStatusSchema = z.enum(['open', 'closed']);
export type LfgPostStatus = z.infer<typeof LfgPostStatusSchema>;

export const CreateLfgPostRequestSchema = z
  .object({
    game: z.string().trim().min(1).max(LFG_GAME_MAX_CHARS),
    note: z.string().trim().max(LFG_NOTE_MAX_CHARS).optional(),
    startsAt: z.number().int().positive(),
    slots: z.number().int().min(LFG_MIN_SLOTS).max(LFG_MAX_SLOTS),
  })
  .strict();
export type CreateLfgPostRequest = z.infer<typeof CreateLfgPostRequestSchema>;

export const LfgPostItemSchema = z.object({
  id: z.number().int().positive(),
  authorId: z.string().regex(/^\d{17,20}$/),
  game: z.string().min(1).max(LFG_GAME_MAX_CHARS),
  note: z.string().max(LFG_NOTE_MAX_CHARS).nullable(),
  startsAt: z.number().int().positive(),
  slots: z.number().int().min(LFG_MIN_SLOTS).max(LFG_MAX_SLOTS),
  joinedCount: z.number().int().nonnegative(),
  joinedByMe: z.boolean(),
  threadId: z
    .string()
    .regex(/^\d{17,20}$/)
    .nullable(),
  status: LfgPostStatusSchema,
  createdAt: z.number().int().positive(),
});
export type LfgPostItem = z.infer<typeof LfgPostItemSchema>;

export const LfgListResponseSchema = z.object({
  posts: z.array(LfgPostItemSchema),
});
export type LfgListResponse = z.infer<typeof LfgListResponseSchema>;

export const LfgMutationResponseSchema = z.object({
  ok: z.literal(true),
  post: LfgPostItemSchema,
});
export type LfgMutationResponse = z.infer<typeof LfgMutationResponseSchema>;

/** Builds Discord message Action Row with Join (`mabar:join:<id>`) and Leave (`mabar:leave:<id>`) buttons. */
export function buildLfgDiscordComponents(postId: number) {
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 3,
          label: 'Ikut mabar',
          custom_id: `mabar:join:${postId}`,
        },
        {
          type: 2,
          style: 2,
          label: 'Batal ikut',
          custom_id: `mabar:leave:${postId}`,
        },
      ],
    },
  ] as const;
}
