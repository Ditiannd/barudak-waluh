import { z } from './zod-setup';
import { normalizeDiscordFeedText, sanitizeDiscordMarkdown } from './markdown';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const ALL_ZERO_SNOWFLAKE_RE = /^0+$/;
const CONTROL_AND_BIDI_RE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const HTML_TAG_RE = /<\/?[a-z][^>]{0,120}>/gi;
const UNSAFE_LABEL_CHARS_RE = /[<>"'`\\]/g;

/** D1 cache TTL for GET /api/expressions (10 minutes, T-054 / D10). */
export const EXPRESSIONS_CACHE_TTL_SECONDS = 600;
/** D1 cache TTL for GET /api/forum-faq (5 minutes, T-054 / D6). */
export const FORUM_FAQ_CACHE_TTL_SECONDS = 300;
/** Per-IP rate limit per minute for public expressions and forum FAQ endpoints. */
export const EXPRESSIONS_RATE_LIMIT_PER_MINUTE = 60;
export const FORUM_FAQ_RATE_LIMIT_PER_MINUTE = 60;
/** Bounded collection limits for free-tier D1 cache & Worker CPU safety. */
export const EXPRESSIONS_MAX_EMOJIS = 250;
export const EXPRESSIONS_MAX_STICKERS = 60;
export const FORUM_FAQ_MAX_THREADS = 25;
export const FORUM_FAQ_MAX_EXCERPT_CHARS = 280;
/** Cap starter-message fetches so total upstream calls stay strictly under the 10-subrequest budget. */
export const FORUM_FAQ_MAX_EXCERPT_FETCHES = 6;
/** Discord channel type for PUBLIC_THREAD (never expose private threads publicly). */
export const DISCORD_PUBLIC_THREAD_TYPE = 11;

const SnowflakeSchema = z
  .string()
  .regex(SNOWFLAKE_RE)
  .refine((v) => !ALL_ZERO_SNOWFLAKE_RE.test(v));

function isValidSnowflake(value: string): boolean {
  return SNOWFLAKE_RE.test(value) && !ALL_ZERO_SNOWFLAKE_RE.test(value);
}

// --- D10: Expression Gallery (Guild Emojis & Stickers) ---

export const STICKER_FORMAT_TYPES = {
  1: 'png',
  2: 'apng',
  3: 'lottie',
  4: 'gif',
} as const;

export const ExpressionStickerFormatSchema = z.enum(['png', 'apng', 'lottie', 'gif']);
export type ExpressionStickerFormat = z.infer<typeof ExpressionStickerFormatSchema>;

export const DiscordGuildEmojiSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE).nullable().optional(),
  name: z.string().nullable().optional(),
  animated: z.boolean().optional(),
  available: z.boolean().optional(),
  managed: z.boolean().optional(),
});

export type DiscordGuildEmoji = z.infer<typeof DiscordGuildEmojiSchema>;
export const DiscordGuildEmojisListSchema = z.array(DiscordGuildEmojiSchema);

export const DiscordGuildStickerSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  name: z.string().min(1).max(120),
  description: z.string().nullable().optional(),
  tags: z.string().max(300).optional(),
  format_type: z.number().int().min(1).max(4),
  available: z.boolean().optional(),
});

export type DiscordGuildSticker = z.infer<typeof DiscordGuildStickerSchema>;
export const DiscordGuildStickersListSchema = z.array(DiscordGuildStickerSchema);

export const ExpressionEmojiSchema = z
  .object({
    id: SnowflakeSchema,
    name: z.string().min(1).max(64),
    shortcode: z.string().regex(/^:[A-Za-z0-9_]{1,64}:$/),
    animated: z.boolean(),
    imageUrl: z.string().url(),
  })
  .strict();

export type ExpressionEmoji = z.infer<typeof ExpressionEmojiSchema>;

export const ExpressionStickerSchema = z
  .object({
    id: SnowflakeSchema,
    name: z.string().min(1).max(64),
    shortcode: z.string().regex(/^:[A-Za-z0-9_]{1,64}:$/),
    description: z.string().min(1).max(140).nullable(),
    format: ExpressionStickerFormatSchema,
    imageUrl: z.string().url().nullable(),
  })
  .strict();

export type ExpressionSticker = z.infer<typeof ExpressionStickerSchema>;

export const CachedExpressionsDataSchema = z
  .object({
    emojis: z.array(ExpressionEmojiSchema),
    stickers: z.array(ExpressionStickerSchema),
  })
  .strict();

export type CachedExpressionsData = z.infer<typeof CachedExpressionsDataSchema>;

export const ExpressionsResponseSchema = CachedExpressionsDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
}).strict();

export type ExpressionsResponse = z.infer<typeof ExpressionsResponseSchema>;

/** Strips control/bidi chars and unsafe punctuation from an expression label. */
export function sanitizeExpressionLabel(raw: string, maxChars = 64): string {
  return raw
    .normalize('NFKC')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(UNSAFE_LABEL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/** Extracts a safe Discord shortcode identifier (`[A-Za-z0-9_]`) from an emoji or sticker name. */
export function sanitizeShortcodeName(raw: string, maxChars = 32): string {
  return raw
    .normalize('NFKC')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(/[^A-Za-z0-9_\s-]+/g, '')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxChars);
}

/**
 * Builds the official Discord CDN URL for a custom guild emoji (FACTS.md #58).
 * Uses `cdn.discordapp.com/emojis/:id.webp?size=96&animated=true` for animated emojis
 * and `cdn.discordapp.com/emojis/:id.png?size=96` for static emojis (already allowed in CSP `img-src`).
 */
export function buildDiscordEmojiUrl(id: string, animated: boolean): string | null {
  if (!isValidSnowflake(id)) {
    return null;
  }
  return animated
    ? `https://cdn.discordapp.com/emojis/${id}.webp?size=96&animated=true`
    : `https://cdn.discordapp.com/emojis/${id}.png?size=96`;
}

/**
 * Builds the official Discord CDN URL for a guild sticker (FACTS.md #58).
 * PNG/APNG stickers use `cdn.discordapp.com/stickers/:id.png`; GIF stickers use
 * `media.discordapp.net/stickers/:id.gif`; Lottie stickers (JSON) return `null`.
 */
export function buildDiscordStickerUrl(id: string, formatType: number): string | null {
  if (!isValidSnowflake(id)) {
    return null;
  }
  if (formatType === 1 || formatType === 2) {
    return `https://cdn.discordapp.com/stickers/${id}.png`;
  }
  if (formatType === 4) {
    return `https://media.discordapp.net/stickers/${id}.gif`;
  }
  return null;
}

/** Transforms raw Discord guild emojis into sanitized, copy-ready `ExpressionEmoji[]`. */
export function transformGuildEmojis(
  rawEmojis: readonly DiscordGuildEmoji[],
  limit: number = EXPRESSIONS_MAX_EMOJIS,
): ExpressionEmoji[] {
  const cap = Math.max(1, Math.min(limit, EXPRESSIONS_MAX_EMOJIS));
  const seen = new Set<string>();
  const items: ExpressionEmoji[] = [];

  for (const emoji of rawEmojis) {
    if (emoji.available === false || !emoji.id || !emoji.name) {
      continue;
    }
    if (!isValidSnowflake(emoji.id) || seen.has(emoji.id)) {
      continue;
    }
    const safeName = sanitizeShortcodeName(emoji.name, 64);
    if (!safeName) {
      continue;
    }
    const animated = emoji.animated === true;
    const imageUrl = buildDiscordEmojiUrl(emoji.id, animated);
    if (!imageUrl) {
      continue;
    }

    seen.add(emoji.id);
    items.push({
      id: emoji.id,
      name: safeName,
      shortcode: `:${safeName}:`,
      animated,
      imageUrl,
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return items.slice(0, cap);
}

/** Transforms raw Discord guild stickers into sanitized `ExpressionSticker[]`. */
export function transformGuildStickers(
  rawStickers: readonly DiscordGuildSticker[],
  limit: number = EXPRESSIONS_MAX_STICKERS,
): ExpressionSticker[] {
  const cap = Math.max(1, Math.min(limit, EXPRESSIONS_MAX_STICKERS));
  const seen = new Set<string>();
  const items: ExpressionSticker[] = [];

  for (const sticker of rawStickers) {
    if (sticker.available === false || !isValidSnowflake(sticker.id) || seen.has(sticker.id)) {
      continue;
    }
    const label = sanitizeExpressionLabel(sticker.name, 64);
    if (!label) {
      continue;
    }
    const slug = sanitizeShortcodeName(label, 32) || `sticker_${sticker.id.slice(-4)}`;
    const format =
      STICKER_FORMAT_TYPES[sticker.format_type as keyof typeof STICKER_FORMAT_TYPES] ?? 'png';
    const description = sticker.description
      ? sanitizeExpressionLabel(sticker.description, 140) || null
      : null;

    seen.add(sticker.id);
    items.push({
      id: sticker.id,
      name: label,
      shortcode: `:${slug}:`,
      description,
      format,
      imageUrl: buildDiscordStickerUrl(sticker.id, sticker.format_type),
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return items.slice(0, cap);
}

// --- D6: Forum Threads as FAQ ---

export const DiscordForumTagSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  name: z.string().min(1).max(64),
});

export type DiscordForumTag = z.infer<typeof DiscordForumTagSchema>;

export const DiscordForumChannelSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  available_tags: z.array(DiscordForumTagSchema).optional().default([]),
});

export const DiscordThreadMetadataSchema = z.object({
  archived: z.boolean().optional(),
  archive_timestamp: z.string().nullable().optional(),
  create_timestamp: z.string().nullable().optional(),
  locked: z.boolean().optional(),
});

export const DiscordForumThreadSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  parent_id: z.string().regex(SNOWFLAKE_RE).nullable().optional(),
  type: z.number().int(),
  name: z.string().min(1).max(150),
  applied_tags: z.array(z.string().regex(SNOWFLAKE_RE)).optional().default([]),
  message_count: z.number().int().min(0).optional(),
  thread_metadata: DiscordThreadMetadataSchema.optional(),
});

export type DiscordForumThread = z.infer<typeof DiscordForumThreadSchema>;

export const DiscordActiveThreadsResponseSchema = z.object({
  threads: z.array(DiscordForumThreadSchema).default([]),
});

export const DiscordArchivedThreadsResponseSchema = z.object({
  threads: z.array(DiscordForumThreadSchema).default([]),
  has_more: z.boolean().optional(),
});

export const DiscordStarterMessageSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  content: z.string().default(''),
  timestamp: z.string().min(1).optional(),
});

export const ForumFaqTagSchema = z
  .object({
    id: SnowflakeSchema,
    name: z.string().min(1).max(50),
  })
  .strict();

export type ForumFaqTag = z.infer<typeof ForumFaqTagSchema>;

export const ForumFaqThreadSchema = z
  .object({
    id: SnowflakeSchema,
    title: z.string().min(1).max(120),
    excerpt: z.string().min(1).max(FORUM_FAQ_MAX_EXCERPT_CHARS).nullable(),
    tags: z.array(ForumFaqTagSchema),
    archived: z.boolean(),
    locked: z.boolean(),
    messageCount: z.number().int().min(0).nullable(),
    createdAt: z.string().min(1).nullable(),
    updatedAt: z.string().min(1).nullable(),
  })
  .strict();

export type ForumFaqThread = z.infer<typeof ForumFaqThreadSchema>;

export const CachedForumFaqDataSchema = z
  .object({
    configured: z.boolean(),
    threads: z.array(ForumFaqThreadSchema),
    availableTags: z.array(ForumFaqTagSchema),
  })
  .strict();

export type CachedForumFaqData = z.infer<typeof CachedForumFaqDataSchema>;

export const ForumFaqResponseSchema = CachedForumFaqDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
}).strict();

export type ForumFaqResponse = z.infer<typeof ForumFaqResponseSchema>;

/**
 * Extracts a safe, plain-text first-post excerpt from hostile Discord forum starter text (R6).
 * Runs through `normalizeDiscordFeedText` + `sanitizeDiscordMarkdown` allow-list parser, strips
 * raw HTML tags, mentions, control/bidi chars, and javascript:/data: schemes, and bounds length.
 */
export function sanitizeForumFaqExcerpt(
  raw: string,
  maxChars: number = FORUM_FAQ_MAX_EXCERPT_CHARS,
): string | null {
  const withoutTags = normalizeDiscordFeedText(raw).replace(HTML_TAG_RE, ' ');
  const blocks = sanitizeDiscordMarkdown(withoutTags);
  const parts: string[] = [];

  for (const block of blocks) {
    const line = block.inlines
      .map((inline) => (inline.type === 'link' ? inline.label : inline.text))
      .join('');
    if (line.trim().length > 0) {
      parts.push(line.trim());
    }
  }

  const collapsed = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) {
    return null;
  }
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Sanitizes a Discord forum thread title or tag name as plain text (R6). */
export function sanitizeForumFaqTitle(raw: string, maxChars = 120): string {
  return normalizeDiscordFeedText(raw)
    .replace(HTML_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

export interface TransformForumFaqOptions {
  faqChannelId: string;
  activeThreads: readonly DiscordForumThread[];
  archivedThreads: readonly DiscordForumThread[];
  availableTags?: readonly DiscordForumTag[] | undefined;
  starterMessagesById?: ReadonlyMap<string, string> | undefined;
  limit?: number | undefined;
}

function compareThreadRecency(a: ForumFaqThread, b: ForumFaqThread): number {
  if (a.archived !== b.archived) {
    return a.archived ? 1 : -1;
  }
  const timeA = Date.parse(a.updatedAt ?? a.createdAt ?? '') || 0;
  const timeB = Date.parse(b.updatedAt ?? b.createdAt ?? '') || 0;
  if (timeA !== timeB) {
    return timeB - timeA;
  }
  return b.id.localeCompare(a.id);
}

/**
 * Filters, deduplicates, and sanitizes active + archived public forum threads for a configured
 * FAQ forum channel (`T-054` / `D6`). Strictly excludes private threads and other channels.
 */
export function transformForumFaqThreads(options: TransformForumFaqOptions): {
  threads: ForumFaqThread[];
  availableTags: ForumFaqTag[];
} {
  const cap = Math.max(1, Math.min(options.limit ?? FORUM_FAQ_MAX_THREADS, FORUM_FAQ_MAX_THREADS));
  const tagMap = new Map<string, ForumFaqTag>();

  for (const tag of options.availableTags ?? []) {
    if (!isValidSnowflake(tag.id)) {
      continue;
    }
    const cleanName = sanitizeForumFaqTitle(tag.name, 50);
    if (cleanName) {
      tagMap.set(tag.id, { id: tag.id, name: cleanName });
    }
  }

  const seen = new Set<string>();
  const threads: ForumFaqThread[] = [];

  const collect = (rawList: readonly DiscordForumThread[], defaultArchived: boolean) => {
    for (const thread of rawList) {
      if (!isValidSnowflake(thread.id) || seen.has(thread.id)) {
        continue;
      }
      if (thread.parent_id !== options.faqChannelId || thread.type !== DISCORD_PUBLIC_THREAD_TYPE) {
        continue;
      }
      const title = sanitizeForumFaqTitle(thread.name, 120);
      if (!title) {
        continue;
      }

      const tags: ForumFaqTag[] = [];
      for (const tagId of thread.applied_tags ?? []) {
        const mapped = tagMap.get(tagId);
        if (mapped) {
          tags.push(mapped);
        }
      }

      const rawStarter = options.starterMessagesById?.get(thread.id);
      const excerpt = rawStarter ? sanitizeForumFaqExcerpt(rawStarter) : null;
      const archived = thread.thread_metadata?.archived ?? defaultArchived;
      const locked = thread.thread_metadata?.locked ?? false;
      const createdAt = thread.thread_metadata?.create_timestamp ?? null;
      const updatedAt = thread.thread_metadata?.archive_timestamp ?? createdAt;

      seen.add(thread.id);
      threads.push({
        id: thread.id,
        title,
        excerpt,
        tags,
        archived,
        locked,
        messageCount: thread.message_count ?? null,
        createdAt,
        updatedAt,
      });
    }
  };

  collect(options.activeThreads, false);
  collect(options.archivedThreads, true);

  threads.sort(compareThreadRecency);
  return {
    threads: threads.slice(0, cap),
    availableTags: Array.from(tagMap.values()),
  };
}
