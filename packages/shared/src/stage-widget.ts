import { z } from './zod-setup';
import { compareSnowflakes } from './widget';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const SNOWFLAKE_SCHEMA = z.string().regex(SNOWFLAKE_RE);

/** Discord channel type for Stage channels (`GUILD_STAGE_VOICE`, docs/FACTS.md #58). */
export const DISCORD_STAGE_CHANNEL_TYPE = 13;

/** Discord channel type for Category channels (`GUILD_CATEGORY`). */
export const DISCORD_CATEGORY_CHANNEL_TYPE = 4;

/** Discord Stage Instance privacy_level enum (`1` deprecated PUBLIC, `2` GUILD_ONLY; docs/FACTS.md #58). */
export const DISCORD_STAGE_PRIVACY_LEVEL = {
  PUBLIC: 1,
  GUILD_ONLY: 2,
} as const;

/** Discord permission bit flags checked against `@everyone` overwrites to exclude private stages. */
export const DISCORD_PERMISSION_VIEW_CHANNEL = 1n << 10n;
export const DISCORD_PERMISSION_CONNECT = 1n << 20n;

export const STAGE_TOPIC_MAX_CHARS = 120;
export const STAGE_CACHE_TTL_SECONDS = 60;
export const STAGE_RATE_LIMIT_PER_MINUTE = 60;
export const STAGE_MAX_CHANNELS_PER_POLL = 5;

/** Strict allow-list of the 5 official Discord guild widget PNG styles (docs/FACTS.md #5). */
export const DISCORD_WIDGET_STYLES = [
  'shield',
  'banner1',
  'banner2',
  'banner3',
  'banner4',
] as const;

export const WIDGET_IMAGE_CACHE_TTL_SECONDS = 300;
export const WIDGET_IMAGE_RATE_LIMIT_PER_MINUTE = 60;
export const WIDGET_IMAGE_MAX_BYTES = 1_048_576;

export const DiscordWidgetStyleSchema = z.enum(DISCORD_WIDGET_STYLES);
export type DiscordWidgetStyle = z.infer<typeof DiscordWidgetStyleSchema>;

export const WidgetImageQuerySchema = z
  .object({
    style: DiscordWidgetStyleSchema.default('shield'),
  })
  .strict();
export type WidgetImageQuery = z.infer<typeof WidgetImageQuerySchema>;

export const DiscordPermissionOverwriteSchema = z.object({
  id: SNOWFLAKE_SCHEMA,
  type: z.number().int(),
  allow: z.string().regex(/^\d+$/).optional(),
  deny: z.string().regex(/^\d+$/).optional(),
});
export type DiscordPermissionOverwrite = z.infer<typeof DiscordPermissionOverwriteSchema>;

export const DiscordGuildChannelForStageSchema = z.object({
  id: SNOWFLAKE_SCHEMA,
  type: z.number().int(),
  position: z.number().int().optional(),
  parent_id: SNOWFLAKE_SCHEMA.nullable().optional(),
  permission_overwrites: z.array(DiscordPermissionOverwriteSchema).optional(),
});
export type DiscordGuildChannelForStage = z.infer<typeof DiscordGuildChannelForStageSchema>;

export const DiscordGuildChannelsForStageListSchema = z.array(DiscordGuildChannelForStageSchema);

/** Official Discord REST v10 Stage Instance object (`GET /stage-instances/{channel.id}`). */
export const StageInstanceSchema = z.object({
  id: SNOWFLAKE_SCHEMA,
  guild_id: SNOWFLAKE_SCHEMA,
  channel_id: SNOWFLAKE_SCHEMA,
  topic: z.string().min(1).max(200),
  privacy_level: z.union([z.literal(1), z.literal(2)]),
  discoverable_disabled: z.boolean().optional(),
  guild_scheduled_event_id: SNOWFLAKE_SCHEMA.nullable().optional(),
});
export type StageInstance = z.infer<typeof StageInstanceSchema>;

/** Cached D1 payload for `GET /api/stage` (D9). */
export const CachedStageStatusSchema = z.object({
  active: z.boolean(),
  topic: z.string().min(1).max(STAGE_TOPIC_MAX_CHARS).nullable(),
  channelId: SNOWFLAKE_SCHEMA.nullable(),
});
export type CachedStageStatus = z.infer<typeof CachedStageStatusSchema>;

/** Public API response for `GET /api/stage` (D9). */
export const StageStatusResponseSchema = CachedStageStatusSchema.extend({
  updatedAt: z.string().min(1),
  stale: z.boolean(),
});
export type StageStatusResponse = z.infer<typeof StageStatusResponseSchema>;

export const WidgetEmbedSnippetsSchema = z.object({
  imageUrl: z.string().url(),
  markdown: z.string().min(1),
  html: z.string().min(1),
});
export type WidgetEmbedSnippets = z.infer<typeof WidgetEmbedSnippetsSchema>;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Verifies the 8-byte PNG magic signature on proxied widget image bytes. */
export function isPngMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) {
    return false;
  }
  for (let idx = 0; idx < PNG_SIGNATURE.length; idx += 1) {
    if (bytes[idx] !== PNG_SIGNATURE[idx]) {
      return false;
    }
  }
  return true;
}

/** Normalizes and strips control/bidi characters from a Discord Stage topic (R6). */
export function sanitizeStageTopic(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) {
    return null;
  }
  return cleaned.length > STAGE_TOPIC_MAX_CHARS
    ? `${cleaned.slice(0, STAGE_TOPIC_MAX_CHARS - 1)}…`
    : cleaned;
}

function parsePermissionBits(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) {
    return 0n;
  }
  return BigInt(raw);
}

function findEveryoneOverwrite(
  overwrites: readonly DiscordPermissionOverwrite[] | undefined,
  guildId: string,
): DiscordPermissionOverwrite | undefined {
  return overwrites?.find((item) => item.type === 0 && item.id === guildId);
}

/**
 * Determines whether a Discord Stage channel is publicly visible and joinable by `@everyone`
 * (never exposes staff-only or private stage channels where VIEW_CHANNEL or CONNECT is denied).
 */
export function isPublicStageChannel(
  channel: DiscordGuildChannelForStage,
  guildId: string,
  parentCategory?: DiscordGuildChannelForStage,
): boolean {
  if (channel.type !== DISCORD_STAGE_CHANNEL_TYPE) {
    return false;
  }

  const channelOverwrite = findEveryoneOverwrite(channel.permission_overwrites, guildId);
  const channelDeny = parsePermissionBits(channelOverwrite?.deny);
  const channelAllow = parsePermissionBits(channelOverwrite?.allow);

  if (
    (channelDeny & DISCORD_PERMISSION_VIEW_CHANNEL) !== 0n ||
    (channelDeny & DISCORD_PERMISSION_CONNECT) !== 0n
  ) {
    return false;
  }

  const parentOverwrite = findEveryoneOverwrite(parentCategory?.permission_overwrites, guildId);
  const parentDeny = parsePermissionBits(parentOverwrite?.deny);

  if (
    (parentDeny & DISCORD_PERMISSION_VIEW_CHANNEL) !== 0n &&
    (channelAllow & DISCORD_PERMISSION_VIEW_CHANNEL) === 0n
  ) {
    return false;
  }

  if (
    (parentDeny & DISCORD_PERMISSION_CONNECT) !== 0n &&
    (channelAllow & DISCORD_PERMISSION_CONNECT) === 0n
  ) {
    return false;
  }

  return true;
}

/**
 * Extracts publicly accessible Stage channel IDs from a guild channel list, sorted deterministically
 * by channel position then snowflake ID, capped to stay within the per-request subrequest budget.
 */
export function selectPublicStageChannelIds(
  channels: readonly DiscordGuildChannelForStage[],
  guildId: string,
  maxChannels: number = STAGE_MAX_CHANNELS_PER_POLL,
): string[] {
  const categoriesById = new Map<string, DiscordGuildChannelForStage>();
  for (const ch of channels) {
    if (ch.type === DISCORD_CATEGORY_CHANNEL_TYPE) {
      categoriesById.set(ch.id, ch);
    }
  }

  return channels
    .filter((ch) => {
      const parent = ch.parent_id ? categoriesById.get(ch.parent_id) : undefined;
      return isPublicStageChannel(ch, guildId, parent);
    })
    .sort((a, b) => {
      const posDiff = (a.position ?? 0) - (b.position ?? 0);
      if (posDiff !== 0) {
        return posDiff;
      }
      return compareSnowflakes(a.id, b.id);
    })
    .slice(0, Math.max(0, maxChannels))
    .map((ch) => ch.id);
}

/** Validates a Discord Stage Instance against the expected guild/channel and produces the safe cached shape. */
export function buildStageStatusFromInstance(
  instance: StageInstance,
  expectedGuildId: string,
  expectedChannelId: string,
): CachedStageStatus | null {
  if (instance.guild_id !== expectedGuildId || instance.channel_id !== expectedChannelId) {
    return null;
  }
  return CachedStageStatusSchema.parse({
    active: true,
    topic: sanitizeStageTopic(instance.topic),
    channelId: instance.channel_id,
  });
}

/** Builds the official Discord widget PNG URL from a validated snowflake and allow-listed style. */
export function buildOfficialDiscordWidgetImageUrl(
  guildId: string,
  style: DiscordWidgetStyle,
): string {
  const validGuildId = SNOWFLAKE_SCHEMA.parse(guildId);
  const validStyle = DiscordWidgetStyleSchema.parse(style);
  return `https://discord.com/api/guilds/${validGuildId}/widget.png?style=${validStyle}`;
}

/** Builds the same-origin Worker proxy path used in <img> tags under strict CSP. */
export function buildLocalWidgetImagePath(style: DiscordWidgetStyle): string {
  const validStyle = DiscordWidgetStyleSchema.parse(style);
  return `/api/widget-image?style=${validStyle}`;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeMarkdownAlt(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/[[\]\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface BuildWidgetEmbedSnippetsOptions {
  guildId: string;
  style: DiscordWidgetStyle;
  siteName: string;
  inviteUrl: string;
}

/** Builds copyable official Markdown and HTML embed snippets for a validated Discord widget style. */
export function buildWidgetEmbedSnippets(
  options: BuildWidgetEmbedSnippetsOptions,
): WidgetEmbedSnippets {
  const imageUrl = buildOfficialDiscordWidgetImageUrl(options.guildId, options.style);
  const parsedInvite = new URL(options.inviteUrl);
  if (parsedInvite.protocol !== 'https:') {
    throw new Error('Invite URL must use https://');
  }
  const safeInviteUrl = parsedInvite.toString();
  const cleanName =
    options.siteName
      .normalize('NFKC')
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Discord';

  const mdAlt = escapeMarkdownAlt(`${cleanName} Discord`);
  const htmlAlt = escapeHtmlAttr(`${cleanName} Discord`);
  const htmlHref = escapeHtmlAttr(safeInviteUrl);
  const htmlSrc = escapeHtmlAttr(imageUrl);

  return WidgetEmbedSnippetsSchema.parse({
    imageUrl,
    markdown: `[![${mdAlt}](${imageUrl})](${safeInviteUrl})`,
    html: `<a href="${htmlHref}" target="_blank" rel="noopener noreferrer"><img src="${htmlSrc}" alt="${htmlAlt}" /></a>`,
  });
}
