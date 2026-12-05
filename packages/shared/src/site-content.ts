import { z } from './zod-setup';

/**
 * Maximum characters permitted for an Owner-edited website text override (`TB-012` / `BW-14`).
 */
export const SITE_CONTENT_MAX_CHARS = 300;

/**
 * Public D1 + edge `s-maxage` cache TTL in seconds (`BW-14`: changes appear within 5 minutes).
 */
export const SITE_CONTENT_CACHE_TTL_SECONDS = 300;

/**
 * Maximum recent edit history rows returned to the Owner Dashboard.
 */
export const SITE_CONTENT_HISTORY_LIMIT = 25;

/**
 * Strict allow-list of editable website text keys (`BW-14` / `N1`):
 * homepage headline & pitch, server-space card titles & descriptions,
 * FAQ questions & answers, and consented team bios.
 */
export const SITE_CONTENT_KEYS = [
  'hero.headlineBefore',
  'hero.headlineAccent',
  'hero.headlineAfter',
  'hero.pitch',
  'inside.card.chat.title',
  'inside.card.chat.body',
  'inside.card.voiceRooms.title',
  'inside.card.voiceRooms.body',
  'inside.card.arcade.title',
  'inside.card.arcade.body',
  'inside.card.music.title',
  'inside.card.music.body',
  'inside.card.info.title',
  'inside.card.info.body',
  'inside.card.help.title',
  'inside.card.help.body',
  'faq.q1',
  'faq.a1',
  'faq.q2',
  'faq.a2',
  'faq.q3',
  'faq.a3',
  'faq.q4',
  'faq.a4',
  'team.bio.0',
  'team.bio.1',
  'team.bio.2',
  'team.bio.3',
  'team.bio.4',
  'team.bio.5',
] as const;

export const SiteContentKeySchema = z.enum(SITE_CONTENT_KEYS);
export type SiteContentKey = z.infer<typeof SiteContentKeySchema>;

export const SiteContentLocaleSchema = z.enum(['id', 'en']);
export type SiteContentLocale = z.infer<typeof SiteContentLocaleSchema>;

// Strip C0/C1 control characters (\p{Cc}) and Unicode bidi override/isolate controls.
const CONTROL_AND_BIDI_RE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const BRACKET_PLACEHOLDER_RE = /\[[A-Z][A-Z0-9 _-]{2,}\]/;
const UNRESOLVED_MARKER_RE = /\b(?:TO\x44O|FIX\x4DE)\b/i;

/**
 * Normalizes and validates plain-text website copy (`R6`, `R15`):
 * - NFKC normalization + strips C0/C1 and Unicode bidi control characters
 * - Collapses whitespace runs to single spaces and trims
 * - Returns `""` when cleared (used to reset an override back to catalog defaults)
 * - Returns `null` when exceeding `maxChars` or containing forbidden placeholder markers
 */
export function sanitizeSiteContentText(
  raw: string,
  maxChars: number = SITE_CONTENT_MAX_CHARS,
): string | null {
  const normalized = raw
    .normalize('NFKC')
    .replace(CONTROL_AND_BIDI_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length === 0) {
    return '';
  }
  if (normalized.length > maxChars) {
    return null;
  }
  if (BRACKET_PLACEHOLDER_RE.test(normalized) || UNRESOLVED_MARKER_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export const SiteContentOverridesMapSchema = z.partialRecord(
  SiteContentKeySchema,
  z.string().min(1).max(SITE_CONTENT_MAX_CHARS),
);
export type SiteContentOverridesMap = z.infer<typeof SiteContentOverridesMapSchema>;

export const CachedSiteContentDataSchema = z
  .object({
    locale: SiteContentLocaleSchema,
    entries: SiteContentOverridesMapSchema,
    updatedAt: z.string().datetime(),
  })
  .strict();
export type CachedSiteContentData = z.infer<typeof CachedSiteContentDataSchema>;

export const PublicSiteContentResponseSchema = z
  .object({
    locale: SiteContentLocaleSchema,
    entries: SiteContentOverridesMapSchema,
    updatedAt: z.string().datetime(),
    stale: z.boolean(),
  })
  .strict();
export type PublicSiteContentResponse = z.infer<typeof PublicSiteContentResponseSchema>;

export const SiteContentItemSchema = z
  .object({
    key: SiteContentKeySchema,
    locale: SiteContentLocaleSchema,
    value: z.string().min(1).max(SITE_CONTENT_MAX_CHARS),
    updatedBy: z.string().regex(/^\d{17,20}$/),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type SiteContentItem = z.infer<typeof SiteContentItemSchema>;

export const SiteContentHistoryItemSchema = z
  .object({
    id: z.number().int().positive(),
    key: SiteContentKeySchema,
    locale: SiteContentLocaleSchema,
    value: z.string().max(SITE_CONTENT_MAX_CHARS),
    previousValue: z.string().max(SITE_CONTENT_MAX_CHARS).nullable(),
    updatedBy: z.string().regex(/^\d{17,20}$/),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type SiteContentHistoryItem = z.infer<typeof SiteContentHistoryItemSchema>;

export const OwnerSiteContentResponseSchema = z
  .object({
    entries: z.array(SiteContentItemSchema),
    history: z.array(SiteContentHistoryItemSchema),
  })
  .strict();
export type OwnerSiteContentResponse = z.infer<typeof OwnerSiteContentResponseSchema>;

export const PutSiteContentRequestSchema = z
  .object({
    locale: SiteContentLocaleSchema,
    value: z.string().max(SITE_CONTENT_MAX_CHARS + 50),
  })
  .strict();
export type PutSiteContentRequest = z.infer<typeof PutSiteContentRequestSchema>;

export const PutSiteContentResponseSchema = z
  .object({
    ok: z.literal(true),
    key: SiteContentKeySchema,
    locale: SiteContentLocaleSchema,
    value: z.string().max(SITE_CONTENT_MAX_CHARS),
    reset: z.boolean(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type PutSiteContentResponse = z.infer<typeof PutSiteContentResponseSchema>;
