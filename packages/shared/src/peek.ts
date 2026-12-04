import { z } from './zod-setup';
import { buildDiscordUserAvatarUrl } from './auth';
import { DiscordFeedMessageSchema } from './feed';
import { normalizeDiscordFeedText } from './markdown';
import { isHiddenBot } from './widget';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Mandatory publication delay for Intip obrolan messages (docs/BARUDAK-WALUH.md §5). */
export const PEEK_DELAY_SECONDS = 60;
/** Activity counter window (10 minutes). */
export const PEEK_RECENT_WINDOW_SECONDS = 600;
/** Maximum bubbles returned per peek snapshot. */
export const PEEK_MAX_ITEMS = 15;
/** Maximum readable characters per opted-in peek bubble. */
export const PEEK_MAX_TEXT_CHARS = 280;

export const PeekLengthBucketSchema = z.enum(['short', 'medium', 'long']);
export type PeekLengthBucket = z.infer<typeof PeekLengthBucketSchema>;

export const PeekBlurredBubbleSchema = z.object({
  kind: z.literal('blurred'),
  id: z.string().regex(SNOWFLAKE_RE),
  lengthBucket: PeekLengthBucketSchema,
  createdAt: z.string().min(1),
});

export const PeekReadableBubbleSchema = z.object({
  kind: z.literal('readable'),
  id: z.string().regex(SNOWFLAKE_RE),
  authorName: z.string().min(1),
  authorAvatarUrl: z.string().url().nullable(),
  text: z.string().min(1),
  createdAt: z.string().min(1),
});

export const PeekBubbleSchema = z.discriminatedUnion('kind', [
  PeekBlurredBubbleSchema,
  PeekReadableBubbleSchema,
]);

export type PeekBubble = z.infer<typeof PeekBubbleSchema>;

export const CachedPeekDataSchema = z.object({
  bubbles: z.array(PeekBubbleSchema),
  recentCount10m: z.number().int().min(0),
});

export const PeekResponseSchema = CachedPeekDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});

export type PeekResponse = z.infer<typeof PeekResponseSchema>;

const RAW_MENTION_RE = /<@!?\d{17,20}>|<@&\d{17,20}>|<#\d{17,20}>|@(?:everyone|here)\b/gi;
const MARKDOWN_LINK_RE = /\[([^\]\n]{1,120})\]\(([^)\s]+)\)/g;
const URL_RE = /\b(?:https?:\/\/|www\.|discord\.gg\/)\S+/gi;

/**
 * Sanitizes an opted-in member's chat peek message:
 * strips control/bidi chars, removes all Discord mentions and URLs, and bounds length.
 */
export function sanitizePeekText(raw: string): string {
  const withoutMentions = raw.replace(RAW_MENTION_RE, ' ');
  const withoutMdLinks = withoutMentions.replace(MARKDOWN_LINK_RE, (_m, label: string) =>
    URL_RE.test(label) ? ' ' : label,
  );
  const withoutUrls = withoutMdLinks.replace(URL_RE, ' ');
  const normalized = normalizeDiscordFeedText(withoutUrls).replace(/\s+/g, ' ').trim();
  if (normalized.length <= PEEK_MAX_TEXT_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, PEEK_MAX_TEXT_CHARS - 1).trimEnd()}…`;
}

/** Maps message length to a coarse visual width bucket without leaking text or exact length. */
export function computePeekLengthBucket(raw: string): PeekLengthBucket {
  const len = raw.trim().length;
  if (len < 40) {
    return 'short';
  }
  if (len < 110) {
    return 'medium';
  }
  return 'long';
}

export interface TransformPeekOptions {
  optedInUserIds: ReadonlySet<string>;
  hiddenMembers: readonly string[];
  nowSeconds: number;
  limit?: number;
}

/**
 * Transforms raw Discord `#chat-su` messages for Intip obrolan (TB-005 / BW-05):
 * - Excludes all bots and hidden members.
 * - Enforces a strict 60 s delay (`timestamp <= now - 60s`).
 * - Never includes attachments.
 * - Non-opted-in members emit blurred bubbles with zero text, zero author name, and zero avatar.
 * - Opted-in members (`peek_messages` consent) emit readable bubbles with mentions & links stripped.
 */
export function transformPeekMessages(
  rawMessages: readonly z.infer<typeof DiscordFeedMessageSchema>[],
  options: TransformPeekOptions,
): { bubbles: PeekBubble[]; recentCount10m: number } {
  const cap = Math.max(1, Math.min(options.limit ?? PEEK_MAX_ITEMS, 30));
  const cutoffMs = (options.nowSeconds - PEEK_DELAY_SECONDS) * 1000;
  const recentStartMs = (options.nowSeconds - PEEK_RECENT_WINDOW_SECONDS) * 1000;

  let recentCount10m = 0;
  const selected: PeekBubble[] = [];

  for (const msg of rawMessages) {
    const displayName = msg.author.global_name?.trim() || msg.author.username;
    if (
      msg.author.bot === true ||
      isHiddenBot(msg.author.username, options.hiddenMembers) ||
      isHiddenBot(displayName, options.hiddenMembers)
    ) {
      continue;
    }

    const msgMs = Date.parse(msg.timestamp);
    if (!Number.isFinite(msgMs) || msgMs > cutoffMs) {
      continue;
    }

    if (msgMs >= recentStartMs) {
      recentCount10m += 1;
    }

    if (selected.length >= cap) {
      continue;
    }

    if (options.optedInUserIds.has(msg.author.id)) {
      const cleanText = sanitizePeekText(msg.content);
      if (cleanText.length === 0) {
        continue;
      }
      selected.push({
        kind: 'readable',
        id: msg.id,
        authorName: normalizeDiscordFeedText(displayName) || msg.author.username,
        authorAvatarUrl: buildDiscordUserAvatarUrl(msg.author.id, msg.author.avatar),
        text: cleanText,
        createdAt: msg.timestamp,
      });
    } else {
      // Blurred bubble: never include message text, author name, or avatar (BW-05 acceptance).
      selected.push({
        kind: 'blurred',
        id: msg.id,
        lengthBucket: computePeekLengthBucket(msg.content),
        createdAt: msg.timestamp,
      });
    }
  }

  // Return chronological order (oldest -> newest) for natural chat reading.
  selected.reverse();
  return { bubbles: selected, recentCount10m };
}
