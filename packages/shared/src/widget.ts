import { z } from './zod-setup';

const ALLOWED_AVATAR_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

/** Zod schema for Discord public guild widget JSON (/api/guilds/:id/widget.json). */
export const DiscordWidgetChannelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  position: z.number().int(),
});

export const DiscordWidgetMemberSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  status: z.enum(['online', 'idle', 'dnd', 'offline']).catch('online'),
  avatar_url: z.string().optional(),
  channel_id: z.string().nullable().optional(),
  game: z.object({ name: z.string().min(1) }).optional(),
});

export const DiscordWidgetResponseSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  instant_invite: z.string().nullable().optional(),
  presence_count: z.number().int().nonnegative(),
  channels: z.array(DiscordWidgetChannelSchema).default([]),
  members: z.array(DiscordWidgetMemberSchema).default([]),
});

export interface WidgetMemberView {
  id: string;
  name: string;
  status: 'online' | 'idle' | 'dnd' | 'offline';
  avatarUrl: string | null;
  gameName: string | null;
  channelId: string | null;
}

export interface WidgetVoiceChannelView {
  id: string;
  name: string;
  position: number;
  members: WidgetMemberView[];
}

export interface LiveWidgetSnapshot {
  guildId: string;
  guildName: string;
  onlineHumans: number;
  voiceChannels: WidgetVoiceChannelView[];
  members: WidgetMemberView[];
  fetchedAt: string;
}

const PRE_NFKC_SYMBOLS_RE = /[\u00A9\u00AE\u2116\u2120-\u2122]/g;

/** Normalizes display names ignoring case, spaces, emoji, and symbols for bot matching. */
export function normalizeMemberName(name: string): string {
  // Strip trademark/service-mark symbols before NFKC so `™` (U+2122) does not expand into "tm".
  return name
    .replace(PRE_NFKC_SYMBOLS_RE, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Returns true when a member name matches any configured hidden bot name. */
export function isHiddenBot(name: string, hiddenMembers: readonly string[]): boolean {
  const target = normalizeMemberName(name);
  if (!target) {
    return false;
  }
  return hiddenMembers.some((hidden) => normalizeMemberName(hidden) === target);
}

/** Compares two Discord snowflake ID strings chronologically without numeric conversion (R5). */
export function compareSnowflakes(a: string, b: string): number {
  if (a.length !== b.length) {
    return a.length - b.length;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function sanitizeAvatarUrl(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' && ALLOWED_AVATAR_HOSTS.has(parsed.hostname)) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Validates raw Discord widget JSON, hides bots everywhere, and sorts voice channels. */
export function transformWidgetSnapshot(
  raw: unknown,
  hiddenMembers: readonly string[],
  fetchedAt: Date = new Date(),
): LiveWidgetSnapshot {
  const parsed = DiscordWidgetResponseSchema.parse(raw);

  const members: WidgetMemberView[] = parsed.members
    .filter((member) => !isHiddenBot(member.username, hiddenMembers))
    .map((member) => ({
      id: member.id,
      name: member.username,
      status: member.status,
      avatarUrl: sanitizeAvatarUrl(member.avatar_url),
      gameName: member.game?.name ?? null,
      channelId: member.channel_id ?? null,
    }));

  const membersByChannel = new Map<string, WidgetMemberView[]>();
  for (const member of members) {
    if (!member.channelId) {
      continue;
    }
    const list = membersByChannel.get(member.channelId) ?? [];
    list.push(member);
    membersByChannel.set(member.channelId, list);
  }

  const voiceChannels: WidgetVoiceChannelView[] = [...parsed.channels]
    .sort((a, b) => a.position - b.position || compareSnowflakes(a.id, b.id))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      position: channel.position,
      members: membersByChannel.get(channel.id) ?? [],
    }));

  return {
    guildId: parsed.id,
    guildName: parsed.name,
    onlineHumans: members.length,
    voiceChannels,
    members,
    fetchedAt: fetchedAt.toISOString(),
  };
}

export interface LiveGameGroup {
  name: string;
  playerCount: number;
  players: WidgetMemberView[];
}

/**
 * Aggregates online human members by game name (case-insensitive) for the Live Game tab (BW-03).
 * Sorted by playerCount descending, then game name ascending.
 */
export function aggregateLiveGames(members: readonly WidgetMemberView[]): LiveGameGroup[] {
  const groups = new Map<string, LiveGameGroup>();
  for (const member of members) {
    const rawName = member.gameName?.trim();
    if (!rawName) {
      continue;
    }
    const key = rawName.toLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.playerCount += 1;
      existing.players.push(member);
    } else {
      groups.set(key, {
        name: rawName,
        playerCount: 1,
        players: [member],
      });
    }
  }
  return Array.from(groups.values()).sort(
    (a, b) => b.playerCount - a.playerCount || a.name.localeCompare(b.name),
  );
}
