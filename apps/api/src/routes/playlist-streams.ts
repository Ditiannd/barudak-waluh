import {
  CachedLiveStreamsDataSchema,
  CreateSongRequestSchema,
  LIVE_STREAMS_CACHE_TTL_SECONDS,
  LIVE_STREAMS_MAX_USERS,
  LiveStreamsResponseSchema,
  MAX_FORM_BODY_BYTES,
  SONGS_TOP_LIMIT,
  SONG_ARTIST_MAX_CHARS,
  SONG_DAILY_LIMIT,
  SONG_TITLE_MAX_CHARS,
  SongItemSchema,
  SongMutationResponseSchema,
  SongsListResponseSchema,
  buildPlaylistEmbedUrl,
  getZonedClockParts,
  isHiddenBot,
  parseAllowedSongUrl,
  parseLanyardStream,
  sanitizePlaylistText,
  type HubConfig,
  type LiveStreamItem,
  type LiveStreamsResponse,
  type SongItem,
  type SongMutationResponse,
  type SongsListResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { resolveAuthenticatedSession } from '../auth/sessions';
import { createD1Cache } from '../cache/d1-cache';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const LANYARD_TIMEOUT_MS = 5_000;

export const LIVE_STREAMS_CACHE_CONTROL = 'public, s-maxage=60';

export function liveStreamsCacheKey(guildId: string): string {
  return `live:streams:${guildId}`;
}

export interface PlaylistRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface SongRow {
  id: number;
  author_id: string;
  title: string;
  artist: string;
  url: string;
  created_at: number;
  vote_count: number;
  voted_by_me: number;
}

function assertCommunityEnabled(config: HubConfig): void {
  if (!config.modules.community) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Community module is disabled',
    });
  }
}

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

function parseSongId(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid song ID' });
  }
  return parsed;
}

async function readBoundedJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json',
    });
  }
  const raw = await request.text();
  if (textEncoder.encode(raw).byteLength > MAX_FORM_BODY_BYTES) {
    throw new AppError({
      status: 413,
      code: 'BAD_REQUEST',
      message: 'Request body exceeds maximum allowed size',
    });
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body must be valid JSON',
    });
  }
}

function mapSongRow(row: SongRow): SongItem {
  const parsedUrl = parseAllowedSongUrl(row.url);
  return SongItemSchema.parse({
    id: row.id,
    authorId: row.author_id,
    title: row.title,
    artist: row.artist,
    url: parsedUrl?.url ?? row.url,
    provider: parsedUrl?.provider ?? 'youtube',
    voteCount: Number(row.vote_count ?? 0),
    votedByMe: Number(row.voted_by_me ?? 0) > 0,
    createdAt: row.created_at,
  });
}

async function fetchSongById(
  db: D1Database,
  songId: number,
  viewerId: string | null,
): Promise<SongItem | null> {
  const row = await db
    .prepare(
      `SELECT s.id, s.author_id, s.title, s.artist, s.url, s.created_at,
              (SELECT COUNT(*) FROM song_votes v WHERE v.song_id = s.id) AS vote_count,
              CASE WHEN ?2 IS NOT NULL AND EXISTS (
                SELECT 1 FROM song_votes v2 WHERE v2.song_id = s.id AND v2.user_id = ?2
              ) THEN 1 ELSE 0 END AS voted_by_me
       FROM songs s
       WHERE s.id = ?1`,
    )
    .bind(songId, viewerId)
    .first<SongRow>();
  return row ? mapSongRow(row) : null;
}

/**
 * GET /api/songs (`TB-028` / `BW-26`):
 * Returns the Top 10 community song suggestions of the current month sorted by votes,
 * plus the Owner's optional validated Spotify/YouTube playlist link.
 */
export async function handleGetSongs(
  options: PlaylistRouteOptions,
): Promise<{ payload: SongsListResponse; isAuthenticated: boolean }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { day } = getZonedClockParts(now, options.config.site.timezone);
  const month = day.slice(0, 7);
  // Start of current month (UTC-safe conservative window: 31 days back, then filtered by month)
  const monthStartUnix = Math.floor(Date.parse(`${month}-01T00:00:00Z`) / 1000) - 86_400;

  let viewerId: string | null = null;
  const pepper =
    typeof options.env.SESSION_PEPPER === 'string' ? options.env.SESSION_PEPPER.trim() : '';
  if (pepper) {
    const sess = await resolveAuthenticatedSession(options.request, {
      db: options.db,
      pepper,
      environment: options.environment,
      nowSeconds: now,
    });
    viewerId = sess?.userId ?? null;
  }

  const [rows, flagRow] = await Promise.all([
    options.db
      .prepare(
        `SELECT s.id, s.author_id, s.title, s.artist, s.url, s.created_at,
                (SELECT COUNT(*) FROM song_votes v WHERE v.song_id = s.id) AS vote_count,
                CASE WHEN ?1 IS NOT NULL AND EXISTS (
                  SELECT 1 FROM song_votes v2 WHERE v2.song_id = s.id AND v2.user_id = ?1
                ) THEN 1 ELSE 0 END AS voted_by_me
         FROM songs s
         WHERE s.created_at >= ?2
         ORDER BY vote_count DESC, s.created_at DESC
         LIMIT ?3`,
      )
      .bind(viewerId, monthStartUnix, SONGS_TOP_LIMIT)
      .all<SongRow>(),
    options.db
      .prepare("SELECT value FROM flags WHERE key = 'playlist_url'")
      .first<{ value: string }>(),
  ]);

  const playlistUrl = flagRow?.value ? (parseAllowedSongUrl(flagRow.value)?.url ?? null) : null;
  const playlistEmbedUrl = flagRow?.value
    ? (buildPlaylistEmbedUrl(flagRow.value)?.embedUrl ?? null)
    : null;

  return {
    payload: SongsListResponseSchema.parse({
      month,
      playlistUrl,
      playlistEmbedUrl,
      songs: (rows.results ?? []).map(mapSongRow),
    }),
    isAuthenticated: viewerId !== null,
  };
}

/**
 * POST /api/songs (`TB-028` / `BW-26`):
 * Suggests a song (1 per member per day, Spotify or YouTube HTTPS links only, auto-upvotes for author).
 */
export async function handleCreateSong(
  options: PlaylistRouteOptions,
): Promise<SongMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_songs_create_daily',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: SONG_DAILY_LIMIT,
    windowSeconds: 86_400,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/songs' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Only 1 song suggestion per member per day is allowed',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateSongRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid song suggestion payload',
    });
  }
  const safeTitle = sanitizePlaylistText(parsed.data.title, SONG_TITLE_MAX_CHARS);
  const safeArtist = sanitizePlaylistText(parsed.data.artist, SONG_ARTIST_MAX_CHARS);
  const validUrl = parseAllowedSongUrl(parsed.data.url);
  if (!safeTitle || !safeArtist || !validUrl) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Song link must be an HTTPS Spotify or YouTube URL with title and artist',
    });
  }

  const insertRes = await options.db
    .prepare(
      `INSERT INTO songs (author_id, title, artist, url, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
    .bind(authorized.user.id, safeTitle, safeArtist, validUrl.url, now)
    .run();
  const songId = Number(insertRes.meta.last_row_id ?? 1);

  await options.db
    .prepare('INSERT OR IGNORE INTO song_votes (song_id, user_id) VALUES (?1, ?2)')
    .bind(songId, authorized.user.id)
    .run();

  const created = await fetchSongById(options.db, songId, authorized.user.id);
  if (!created) {
    throw new AppError({ status: 500, code: 'INTERNAL', message: 'Failed to load song' });
  }
  return SongMutationResponseSchema.parse({ ok: true, song: created });
}

/** POST /api/songs/:id/vote (`TB-028` / `BW-26`): toggles 1 vote per member per song. */
export async function handleVoteSong(
  options: PlaylistRouteOptions & { rawId: string },
): Promise<SongMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const songId = parseSongId(options.rawId);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_songs_vote',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 30,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/songs/:id/vote' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many vote requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await fetchSongById(options.db, songId, authorized.user.id);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Song not found' });
  }

  if (existing.votedByMe) {
    await options.db
      .prepare('DELETE FROM song_votes WHERE song_id = ?1 AND user_id = ?2')
      .bind(songId, authorized.user.id)
      .run();
  } else {
    await options.db
      .prepare('INSERT OR IGNORE INTO song_votes (song_id, user_id) VALUES (?1, ?2)')
      .bind(songId, authorized.user.id)
      .run();
  }

  const updated = await fetchSongById(options.db, songId, authorized.user.id);
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Song not found' });
  }
  return SongMutationResponseSchema.parse({ ok: true, song: updated });
}

/** DELETE /api/songs/:id (`TB-028` / `BW-26`): author deletes own entry or staff/owner removes any. */
export async function handleDeleteSong(
  options: PlaylistRouteOptions & { rawId: string },
): Promise<{ ok: true; deletedId: number }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const songId = parseSongId(options.rawId);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'member',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_songs_delete',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 20,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'DELETE /api/songs/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await options.db
    .prepare('SELECT id, author_id, title FROM songs WHERE id = ?1')
    .bind(songId)
    .first<{ id: number; author_id: string; title: string }>();
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Song not found' });
  }
  const isStaff = authorized.user.role === 'staff' || authorized.user.role === 'owner';
  if (existing.author_id !== authorized.user.id && !isStaff) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only the author or staff can remove this song',
    });
  }

  await options.db.batch([
    options.db.prepare('DELETE FROM song_votes WHERE song_id = ?1').bind(songId),
    options.db.prepare('DELETE FROM songs WHERE id = ?1').bind(songId),
  ]);

  if (isStaff && existing.author_id !== authorized.user.id) {
    await recordAuditLog({
      db: options.db,
      actorId: authorized.user.id,
      action: 'song_removed_by_staff',
      target: String(songId),
      detail: { authorId: existing.author_id, title: existing.title },
      nowSeconds: () => now,
    });
  }

  return { ok: true, deletedId: songId };
}

async function fetchLanyardStreamForUser(
  userId: string,
  displayName: string,
  fetchFn: typeof fetch,
): Promise<LiveStreamItem | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LANYARD_TIMEOUT_MS);
  try {
    const res = await fetchFn(`https://api.lanyard.rest/v1/users/${userId}`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) {
      return null;
    }
    const stream = parseLanyardStream(await res.json());
    if (!stream) {
      return null;
    }
    return {
      userId,
      displayName,
      title: stream.title,
      details: stream.details,
      url: stream.url,
      provider: stream.provider,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/live/streams (`TB-028` / `BW-27`):
 * Lists opted-in members currently streaming on Twitch or YouTube via Lanyard REST v1.
 * Requires the member to be in `presence.lanyardUsers` AND have BOTH `song_and_game` and
 * `live_badge` consents granted. Cached 60 s in D1 with 24 h stale fallback.
 */
export async function handleGetLiveStreams(options: {
  config: HubConfig;
  db: D1Database | undefined;
  fetchFn?: typeof fetch | undefined;
  nowSeconds?: (() => number) | undefined;
}): Promise<LiveStreamsResponse> {
  if (!options.config.modules.live) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Live module is disabled' });
  }
  const nowFn = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const entries = Object.entries(options.config.presence.lanyardUsers).filter(
    ([name, userId]) =>
      SNOWFLAKE_RE.test(userId) && !isHiddenBot(name, options.config.discord.hiddenMembers),
  );

  if (entries.length === 0 || !options.db) {
    return LiveStreamsResponseSchema.parse({
      streams: [],
      updatedAt: new Date(nowFn() * 1000).toISOString(),
      stale: false,
    });
  }

  const db = options.db;
  const fetchImpl = options.fetchFn ?? fetch;
  const cache = createD1Cache({ db, nowSeconds: nowFn });
  const cached = await cache.getOrFetch({
    key: liveStreamsCacheKey(options.config.discord.guildId),
    ttlSeconds: LIVE_STREAMS_CACHE_TTL_SECONDS,
    schema: CachedLiveStreamsDataSchema,
    fetcher: async () => {
      const [sgRows, lbRows] = await Promise.all([
        db
          .prepare("SELECT user_id FROM consents WHERE scope = 'song_and_game'")
          .all<{ user_id: string }>(),
        db
          .prepare("SELECT user_id FROM consents WHERE scope = 'live_badge'")
          .all<{ user_id: string }>(),
      ]);
      const sgSet = new Set((sgRows.results ?? []).map((r) => r.user_id));
      const lbSet = new Set((lbRows.results ?? []).map((r) => r.user_id));

      const eligible = entries
        .filter(([, userId]) => sgSet.has(userId) && lbSet.has(userId))
        .slice(0, LIVE_STREAMS_MAX_USERS);

      if (eligible.length === 0) {
        return { streams: [] };
      }

      const settled = await Promise.all(
        eligible.map(([name, userId]) =>
          fetchLanyardStreamForUser(userId, sanitizePlaylistText(name, 80) || userId, fetchImpl),
        ),
      );
      const streams = settled.filter((s): s is LiveStreamItem => s !== null);
      return { streams };
    },
  });

  return LiveStreamsResponseSchema.parse({
    streams: cached.data.streams,
    updatedAt: cached.updatedAt,
    stale: cached.stale,
  });
}
