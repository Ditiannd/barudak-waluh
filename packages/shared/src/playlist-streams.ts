import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
const DISCORD_MENTION_RE = /@(everyone|here)|<@!?\d+>|<@&\d+>/gi;

export const SONG_TITLE_MAX_CHARS = 80;
export const SONG_ARTIST_MAX_CHARS = 80;
export const SONG_DAILY_LIMIT = 1;
export const SONGS_TOP_LIMIT = 10;
export const LIVE_STREAMS_CACHE_TTL_SECONDS = 60;
/** Max Lanyard lookups per refresh so we stay strictly inside the 10-subrequest budget. */
export const LIVE_STREAMS_MAX_USERS = 8;

const ALLOWED_SONG_SPOTIFY_HOSTS = new Set(['open.spotify.com']);
const ALLOWED_SONG_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'music.youtube.com',
]);

const ALLOWED_STREAM_TWITCH_HOSTS = new Set(['twitch.tv', 'www.twitch.tv', 'm.twitch.tv']);
const ALLOWED_STREAM_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

/** Sanitizes playlist titles/artists (NFKC, strips control/bidi chars & Discord mentions). */
export function sanitizePlaylistText(raw: string, maxChars: number): string {
  return raw
    .normalize('NFKC')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(DISCORD_MENTION_RE, '[mention]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/**
 * Validates a community playlist song URL against Spotify and YouTube HTTPS hosts only
 * (`docs/BARUDAK-WALUH.md` §7, `docs/SECURITY.md` §6). Never fetched by the server.
 */
export function parseAllowedSongUrl(
  raw: string,
): { url: string; provider: 'spotify' | 'youtube' } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 300) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_SONG_SPOTIFY_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'spotify' };
  }
  if (ALLOWED_SONG_YOUTUBE_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'youtube' };
  }
  return null;
}

const EMBED_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Converts a validated Spotify or YouTube playlist/track/video URL into a canonical
 * iframe embed URL restricted strictly to the two CSP `frame-src` origins
 * (`https://open.spotify.com` and `https://www.youtube-nocookie.com`, `BW-26`).
 */
export function buildPlaylistEmbedUrl(
  raw: string,
): { embedUrl: string; provider: 'spotify' | 'youtube' } | null {
  const valid = parseAllowedSongUrl(raw);
  if (!valid) {
    return null;
  }
  const parsed = new URL(valid.url);
  const parts = parsed.pathname.split('/').filter(Boolean);

  if (valid.provider === 'spotify') {
    const startIdx = parts[0] === 'embed' ? 1 : 0;
    const kind = parts[startIdx];
    const id = parts[startIdx + 1];
    if (
      (kind === 'playlist' || kind === 'album' || kind === 'track') &&
      id &&
      EMBED_ID_RE.test(id)
    ) {
      return {
        embedUrl: `https://open.spotify.com/embed/${kind}/${id}`,
        provider: 'spotify',
      };
    }
    return null;
  }

  const listId = parsed.searchParams.get('list');
  if (listId && EMBED_ID_RE.test(listId)) {
    return {
      embedUrl: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(listId)}`,
      provider: 'youtube',
    };
  }

  const host = parsed.hostname.toLowerCase();
  const videoId =
    host === 'youtu.be' ? parts[0] : parts[0] === 'embed' ? parts[1] : parsed.searchParams.get('v');
  if (videoId && EMBED_ID_RE.test(videoId)) {
    return {
      embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}`,
      provider: 'youtube',
    };
  }
  return null;
}

/**
 * Validates a Live stream URL against Twitch and YouTube HTTPS hosts only (`BW-27`).
 */
export function parseAllowedStreamUrl(
  raw: string,
): { url: string; provider: 'twitch' | 'youtube' } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 300) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_STREAM_TWITCH_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'twitch' };
  }
  if (ALLOWED_STREAM_YOUTUBE_HOSTS.has(host)) {
    return { url: parsed.toString(), provider: 'youtube' };
  }
  return null;
}

const LanyardStreamingPayloadSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      discord_user: z
        .object({
          id: z.string().regex(SNOWFLAKE_RE).optional(),
          username: z.string().optional(),
          global_name: z.string().nullable().optional(),
          bot: z.boolean().optional(),
        })
        .optional(),
      activities: z
        .array(
          z.object({
            type: z.number().int(),
            name: z.string().optional(),
            details: z.string().nullable().optional(),
            state: z.string().nullable().optional(),
            url: z.string().nullable().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export interface ParsedLanyardStream {
  title: string;
  details: string | null;
  url: string;
  provider: 'twitch' | 'youtube';
}

/**
 * Extracts an active Discord streaming activity (`type === 1`) from a Lanyard REST v1 payload
 * and validates the stream URL strictly against Twitch/YouTube HTTPS hosts (`BW-27`).
 */
export function parseLanyardStream(raw: unknown): ParsedLanyardStream | null {
  const parsed = LanyardStreamingPayloadSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.success || !parsed.data.data) {
    return null;
  }
  if (parsed.data.data.discord_user?.bot === true) {
    return null;
  }
  const activities = parsed.data.data.activities ?? [];
  for (const act of activities) {
    if (act.type !== 1 || !act.url) {
      continue;
    }
    const valid = parseAllowedStreamUrl(act.url);
    if (!valid) {
      continue;
    }
    const title = sanitizePlaylistText(act.name ?? valid.provider, 80) || valid.provider;
    const rawDetails = act.details ?? act.state ?? '';
    const details = rawDetails ? sanitizePlaylistText(rawDetails, 120) : null;
    return {
      title,
      details: details && details.length > 0 ? details : null,
      url: valid.url,
      provider: valid.provider,
    };
  }
  return null;
}

export const CreateSongRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(SONG_TITLE_MAX_CHARS),
    artist: z.string().trim().min(1).max(SONG_ARTIST_MAX_CHARS),
    url: z.string().trim().min(10).max(300),
  })
  .strict();
export type CreateSongRequest = z.infer<typeof CreateSongRequestSchema>;

export const SongItemSchema = z.object({
  id: z.number().int().positive(),
  authorId: z.string().regex(SNOWFLAKE_RE),
  title: z.string().min(1).max(SONG_TITLE_MAX_CHARS),
  artist: z.string().min(1).max(SONG_ARTIST_MAX_CHARS),
  url: z.string().url(),
  provider: z.enum(['spotify', 'youtube']),
  voteCount: z.number().int().nonnegative(),
  votedByMe: z.boolean(),
  createdAt: z.number().int().nonnegative(),
});
export type SongItem = z.infer<typeof SongItemSchema>;

const ALLOWED_PLAYLIST_EMBED_PREFIXES = [
  'https://open.spotify.com/embed/',
  'https://www.youtube-nocookie.com/embed/',
] as const;

/**
 * Verifies a playlist iframe URL strictly matches the two verified CSP `frame-src` embed
 * prefixes (`https://open.spotify.com/embed/` and `https://www.youtube-nocookie.com/embed/`).
 */
export function isAllowedPlaylistEmbedUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return false;
  }
  const normalized = parsed.toString();
  return ALLOWED_PLAYLIST_EMBED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export const SongsListResponseSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  playlistUrl: z.string().url().nullable(),
  playlistEmbedUrl: z
    .string()
    .url()
    .refine((value) => isAllowedPlaylistEmbedUrl(value), {
      message:
        'Playlist embed URL must use open.spotify.com/embed/ or www.youtube-nocookie.com/embed/',
    })
    .nullable()
    .default(null),
  songs: z.array(SongItemSchema),
});
export type SongsListResponse = z.infer<typeof SongsListResponseSchema>;

export const SongMutationResponseSchema = z.object({
  ok: z.literal(true),
  song: SongItemSchema,
});
export type SongMutationResponse = z.infer<typeof SongMutationResponseSchema>;

export const LiveStreamItemSchema = z.object({
  userId: z.string().regex(SNOWFLAKE_RE),
  displayName: z.string().min(1).max(80),
  title: z.string().min(1).max(80),
  details: z.string().max(120).nullable(),
  url: z.string().url(),
  provider: z.enum(['twitch', 'youtube']),
});
export type LiveStreamItem = z.infer<typeof LiveStreamItemSchema>;

export const CachedLiveStreamsDataSchema = z.object({
  streams: z.array(LiveStreamItemSchema),
});
export type CachedLiveStreamsData = z.infer<typeof CachedLiveStreamsDataSchema>;

export const LiveStreamsResponseSchema = CachedLiveStreamsDataSchema.extend({
  updatedAt: z.string().datetime(),
  stale: z.boolean(),
});
export type LiveStreamsResponse = z.infer<typeof LiveStreamsResponseSchema>;
