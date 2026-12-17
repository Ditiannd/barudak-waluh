import { z } from './zod-setup';
import { normalizeDiscordFeedText } from './markdown';
import { isHiddenBot } from './widget';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Maximum sanitized quote text length stored and displayed on the Quote Wall (T-023 / D3). */
export const QUOTE_CONTENT_MAX_CHARS = 500;
/** Maximum sanitized author display name length for curated quotes. */
export const QUOTE_AUTHOR_MAX_CHARS = 64;
/** Maximum visible quotes returned by public GET /api/quotes. */
export const QUOTES_PUBLIC_LIMIT = 50;
/** Maximum quotes returned by staff GET /api/staff/quotes. */
export const QUOTES_STAFF_LIMIT = 100;
/** Shared D1 & edge cache TTL for GET /api/quotes (docs/DESIGN.md §6.1). */
export const QUOTES_CACHE_TTL_SECONDS = 300;
/** Public GET /api/quotes per-IP rate limit (docs/DESIGN.md §6.1). */
export const QUOTES_RATE_LIMIT_PER_MIN = 60;
/** Staff PATCH /api/staff/quotes/:messageId per-user rate limit. */
export const QUOTES_STAFF_RATE_LIMIT_PER_MIN = 20;

/** Supported normalized Message Context Menu command names for J2 ("Send to website"). */
export const QUOTE_CONTEXT_COMMAND_NAMES = [
  'send to website',
  'kirim ke website',
  'quote',
] as const;

const ZERO_WIDTH_RE = /[\u200B-\u200F\uFEFF]/g;
const CUSTOM_EMOJI_RE = /<a?:([A-Za-z0-9_]{1,32}):\d{17,20}>/g;
const DISCORD_MENTION_RE = /<@!?\d{17,20}>|<@&\d{17,20}>|<#\d{17,20}>|@(?:everyone|here)\b/gi;
const MARKDOWN_LINK_RE = /\[([^\]\n]{1,160})\]\(([^)\s]+)\)/g;
const LINK_OR_SCHEME_RE =
  /\b(?:https?:\/\/|www\.|discord\.gg\/|discord(?:app)?\.com\/invite\/|(?:javascript|data|vbscript):)\S*/gi;

export interface QuoteAuthorCandidate {
  username?: string | null | undefined;
  global_name?: string | null | undefined;
  bot?: boolean | null | undefined;
}

/** Checks whether a Discord Message Context Menu command name maps to the J2 quote curating command. */
export function isQuoteContextCommandName(name: string | null | undefined): boolean {
  if (!name) {
    return false;
  }
  const normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return (QUOTE_CONTEXT_COMMAND_NAMES as readonly string[]).includes(normalized);
}

/**
 * Sanitizes Discord message text for the public Quote Wall (T-023 / D3 / J2, AGENTS.md R6):
 * normalizes NFKC, strips C0/C1/bidi/zero-width control characters, replaces custom emoji tokens
 * with plain `:name:`, strips all Discord mentions and URLs/links, collapses whitespace, and caps length.
 */
export function sanitizeQuoteText(raw: string, maxChars: number = QUOTE_CONTENT_MAX_CHARS): string {
  const cap = Math.max(1, Math.min(maxChars, QUOTE_CONTENT_MAX_CHARS));
  // Normalize NFKC and strip zero-width chars first so obfuscated mentions/URLs cannot bypass stripping.
  const nfkc = raw.normalize('NFKC').replace(ZERO_WIDTH_RE, '');
  const withEmojiNames = nfkc.replace(CUSTOM_EMOJI_RE, ':$1:');
  const withoutMentions = withEmojiNames.replace(DISCORD_MENTION_RE, ' ');
  const withoutMdLinks = withoutMentions.replace(MARKDOWN_LINK_RE, (_m, label: string) => {
    LINK_OR_SCHEME_RE.lastIndex = 0;
    return LINK_OR_SCHEME_RE.test(label) ? ' ' : label;
  });
  const withoutUrls = withoutMdLinks.replace(LINK_OR_SCHEME_RE, ' ');
  const cleaned = normalizeDiscordFeedText(withoutUrls).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= cap) {
    return cleaned;
  }
  if (cap <= 1) {
    return cleaned.slice(0, cap);
  }
  return `${cleaned.slice(0, cap - 1).trimEnd()}…`;
}

/** Sanitizes a Discord display name for quote attribution (plain text, zero mentions/links/controls). */
export function sanitizeQuoteAuthorName(raw: string): string {
  return sanitizeQuoteText(raw, QUOTE_AUTHOR_MAX_CHARS);
}

/**
 * Returns true if the message author is a Discord bot or matches the configured hidden bot roster.
 * Bots are never people and are excluded from curated quotes everywhere (AGENTS.md §4).
 */
export function isQuoteAuthorExcluded(
  author: QuoteAuthorCandidate,
  hiddenMembers: readonly string[],
): boolean {
  if (author.bot === true) {
    return true;
  }
  if (author.username && isHiddenBot(author.username, hiddenMembers)) {
    return true;
  }
  if (author.global_name && isHiddenBot(author.global_name, hiddenMembers)) {
    return true;
  }
  return false;
}

export const PublicQuoteItemSchema = z.object({
  messageId: z.string().regex(SNOWFLAKE_RE),
  channelId: z.string().regex(SNOWFLAKE_RE),
  authorName: z.string().min(1).max(QUOTE_AUTHOR_MAX_CHARS),
  content: z.string().min(1).max(QUOTE_CONTENT_MAX_CHARS),
  createdAt: z.string().datetime(),
});
export type PublicQuoteItem = z.infer<typeof PublicQuoteItemSchema>;

export const StaffQuoteItemSchema = PublicQuoteItemSchema.extend({
  authorId: z.string().regex(SNOWFLAKE_RE),
  hidden: z.boolean(),
});
export type StaffQuoteItem = z.infer<typeof StaffQuoteItemSchema>;

export const CachedQuotesDataSchema = z.object({
  quotes: z.array(PublicQuoteItemSchema),
});
export type CachedQuotesData = z.infer<typeof CachedQuotesDataSchema>;

export const QuotesResponseSchema = CachedQuotesDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});
export type QuotesResponse = z.infer<typeof QuotesResponseSchema>;

export const StaffQuotesListResponseSchema = z.object({
  quotes: z.array(StaffQuoteItemSchema),
});
export type StaffQuotesListResponse = z.infer<typeof StaffQuotesListResponseSchema>;

export const StaffUpdateQuoteRequestSchema = z
  .object({
    hidden: z.boolean(),
  })
  .strict();
export type StaffUpdateQuoteRequest = z.infer<typeof StaffUpdateQuoteRequestSchema>;

export const StaffQuoteMutationResponseSchema = z.object({
  ok: z.literal(true),
  quote: StaffQuoteItemSchema,
});
export type StaffQuoteMutationResponse = z.infer<typeof StaffQuoteMutationResponseSchema>;

export const DiscordQuoteReactionSchema = z.object({
  count: z.number().int().nonnegative(),
  emoji: z.object({
    id: z.string().regex(SNOWFLAKE_RE).nullish(),
    name: z.string().max(64).nullish(),
  }),
});

export const DiscordQuoteChannelMessageSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  channel_id: z.string().regex(SNOWFLAKE_RE).optional(),
  content: z.string().max(4_000).default(''),
  timestamp: z.string().min(1),
  author: z.object({
    id: z.string().regex(SNOWFLAKE_RE),
    username: z.string().min(1).max(64),
    global_name: z.string().max(64).nullish(),
    bot: z.boolean().optional(),
  }),
  reactions: z.array(DiscordQuoteReactionSchema).optional(),
});
export type DiscordQuoteChannelMessage = z.infer<typeof DiscordQuoteChannelMessageSchema>;

export const DiscordQuoteChannelMessagesListSchema = z.array(DiscordQuoteChannelMessageSchema);

export interface ExtractedCuratedQuote {
  messageId: string;
  channelId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: number;
}

export interface ExtractCuratedQuotesOptions {
  channelId: string;
  hiddenMembers: readonly string[];
  requiredReactionEmoji?: string | undefined;
  limit?: number | undefined;
}

/**
 * Extracts sanitized human-authored quotes from a curated Discord channel message batch
 * (`channels.quotes`), excluding bots/hidden bots and optionally requiring a reaction emoji.
 * Preserves all Discord IDs strictly as strings (AGENTS.md R5).
 */
export function extractCuratedChannelQuotes(
  rawMessages: readonly DiscordQuoteChannelMessage[],
  options: ExtractCuratedQuotesOptions,
): ExtractedCuratedQuote[] {
  const cap = Math.max(1, Math.min(options.limit ?? QUOTES_PUBLIC_LIMIT, QUOTES_PUBLIC_LIMIT));
  const emojiFilter = options.requiredReactionEmoji?.trim();
  const out: ExtractedCuratedQuote[] = [];

  for (const msg of rawMessages) {
    if (out.length >= cap) {
      break;
    }
    if (isQuoteAuthorExcluded(msg.author, options.hiddenMembers)) {
      continue;
    }
    if (emojiFilter) {
      const hasMatchingReaction = (msg.reactions ?? []).some(
        (reaction) => reaction.count > 0 && reaction.emoji.name === emojiFilter,
      );
      if (!hasMatchingReaction) {
        continue;
      }
    }

    const content = sanitizeQuoteText(msg.content);
    if (content.length === 0) {
      continue;
    }

    const rawAuthor = msg.author.global_name?.trim() || msg.author.username;
    const authorName = sanitizeQuoteAuthorName(rawAuthor);
    if (authorName.length === 0) {
      continue;
    }

    const parsedMs = Date.parse(msg.timestamp);
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
      continue;
    }

    out.push({
      messageId: msg.id,
      channelId: msg.channel_id ?? options.channelId,
      authorId: msg.author.id,
      authorName,
      content,
      createdAt: Math.floor(parsedMs / 1000),
    });
  }

  return out;
}
