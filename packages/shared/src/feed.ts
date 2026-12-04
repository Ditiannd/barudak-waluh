import { z } from './zod-setup';
import { buildDiscordUserAvatarUrl } from './auth';
import { MarkdownBlockSchema, sanitizeDiscordMarkdown } from './markdown';
import { isHiddenBot } from './widget';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const ALLOWED_ATTACHMENT_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

export const FEED_KEYS = ['announcements', 'rules', 'welcome'] as const;
export const FeedKeySchema = z.enum(FEED_KEYS);
export type FeedKey = z.infer<typeof FeedKeySchema>;

export const DiscordFeedAttachmentSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  url: z.string().url(),
  filename: z.string().min(1).max(200),
  content_type: z.string().optional(),
});

export const DiscordFeedMessageSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  content: z.string().default(''),
  timestamp: z.string().min(1),
  edited_timestamp: z.string().nullable().optional(),
  author: z.object({
    id: z.string().regex(SNOWFLAKE_RE),
    username: z.string().min(1),
    global_name: z.string().nullable().optional(),
    avatar: z.string().nullable().optional(),
    bot: z.boolean().optional(),
  }),
  attachments: z.array(DiscordFeedAttachmentSchema).default([]),
});

export const DiscordFeedMessagesListSchema = z.array(DiscordFeedMessageSchema);

export const FeedAttachmentSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  url: z.string().url(),
  filename: z.string().min(1),
  contentType: z.string().nullable(),
  isImage: z.boolean(),
});

export type FeedAttachment = z.infer<typeof FeedAttachmentSchema>;

export const FeedItemSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
  authorName: z.string().min(1),
  authorAvatarUrl: z.string().url().nullable(),
  blocks: z.array(MarkdownBlockSchema),
  createdAt: z.string().min(1),
  editedAt: z.string().nullable(),
  attachments: z.array(FeedAttachmentSchema),
});

export type FeedItem = z.infer<typeof FeedItemSchema>;

export const CachedFeedDataSchema = z.object({
  key: FeedKeySchema,
  items: z.array(FeedItemSchema),
});

export const FeedResponseSchema = z.object({
  key: FeedKeySchema,
  items: z.array(FeedItemSchema),
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});

export type FeedResponse = z.infer<typeof FeedResponseSchema>;

function sanitizeDiscordAttachmentUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || !ALLOWED_ATTACHMENT_HOSTS.has(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Transforms raw Discord channel messages into sanitized `FeedItem[]` at cache-fill time.
 * Excludes hidden bots, strips hostile markup via allow-list sanitizer, and validates CDN URLs.
 */
export function transformFeedMessages(
  rawMessages: readonly z.infer<typeof DiscordFeedMessageSchema>[],
  options: {
    hiddenMembers: readonly string[];
    limit: number;
  },
): FeedItem[] {
  const items: FeedItem[] = [];
  const cap = Math.max(1, Math.min(options.limit, 50));

  for (const msg of rawMessages) {
    if (items.length >= cap) {
      break;
    }
    const displayName = msg.author.global_name?.trim() || msg.author.username;
    if (
      msg.author.bot === true ||
      isHiddenBot(msg.author.username, options.hiddenMembers) ||
      isHiddenBot(displayName, options.hiddenMembers)
    ) {
      continue;
    }

    const blocks = sanitizeDiscordMarkdown(msg.content);
    const attachments: FeedAttachment[] = [];
    for (const att of msg.attachments) {
      const safeUrl = sanitizeDiscordAttachmentUrl(att.url);
      if (!safeUrl) {
        continue;
      }
      const contentType = att.content_type ?? null;
      attachments.push({
        id: att.id,
        url: safeUrl,
        filename: att.filename,
        contentType,
        isImage: Boolean(contentType && contentType.startsWith('image/')),
      });
    }

    if (blocks.length === 0 && attachments.length === 0) {
      continue;
    }

    items.push({
      id: msg.id,
      authorName: displayName,
      authorAvatarUrl: buildDiscordUserAvatarUrl(msg.author.id, msg.author.avatar),
      blocks,
      createdAt: msg.timestamp,
      editedAt: msg.edited_timestamp ?? null,
      attachments,
    });
  }

  return items;
}
