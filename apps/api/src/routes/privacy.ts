import {
  CONSENT_SCOPES,
  ConsentUpdateRequestSchema,
  DEFAULT_PROFILE_ACCENT,
  MAX_FORM_BODY_BYTES,
  MemberDataExportSchema,
  MemberProfileResponseSchema,
  ProfileAccentSchema,
  ProfileUpdateRequestSchema,
  buildConsentMap,
  type ConsentMap,
  type ConsentScope,
  type HubConfig,
  type MemberDataExport,
  type MemberProfileResponse,
  type ProfileAccent,
} from '@barudak-waluh/shared';
import {
  assertSameOriginAndCsrf,
  isSessionFresh,
  resolveAuthenticatedSession,
  revokeAllUserSessions,
  type SessionRecord,
} from '../auth/sessions';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { serializeClearSecurityCookie } from '../lib/cookies';
import { AppError } from '../lib/errors';
import { deleteMediaObject } from '../lib/media-storage';
import { consumeRateLimit } from '../lib/rate-limit';

const textEncoder = new TextEncoder();
const CONSENT_LIMIT_PER_MIN = 20;
const PROFILE_READ_LIMIT_PER_MIN = 60;
const EXPORT_LIMIT_PER_HOUR = 5;
const DELETE_LIMIT_PER_DAY = 3;

export interface PrivacyRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  mediaBucket?: R2Bucket | undefined;
  environment: string;
  nowSeconds?: (() => number) | undefined;
}

function resolveRequiredPepper(env: Record<string, unknown>): string {
  const raw = env.SESSION_PEPPER;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication service is not configured',
    });
  }
  return raw.trim();
}

function dailySalt(pepper: string, nowSeconds: number): string {
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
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

async function requirePrivacySession(
  options: PrivacyRouteOptions,
  now: number,
  requireCsrf: boolean,
): Promise<{ db: D1Database; pepper: string; session: SessionRecord }> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Database is unavailable',
    });
  }
  const pepper = resolveRequiredPepper(options.env);
  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }
  if (requireCsrf) {
    assertSameOriginAndCsrf(options.request, session, options.config.site.url, options.environment);
  }
  return { db: options.db, pepper, session };
}

async function loadUserConsents(db: D1Database, userId: string): Promise<ConsentMap> {
  const rows = await db
    .prepare('SELECT scope FROM consents WHERE user_id = ?1')
    .bind(userId)
    .all<{ scope: string }>();
  return buildConsentMap((rows.results ?? []).map((r) => r.scope));
}

async function loadUserProfile(
  db: D1Database,
  userId: string,
): Promise<{ accent: ProfileAccent; updatedAt: string | null }> {
  const row = await db
    .prepare('SELECT accent, updated_at FROM profiles WHERE user_id = ?1')
    .bind(userId)
    .first<{ accent: string; updated_at: number }>();

  if (!row) {
    return { accent: DEFAULT_PROFILE_ACCENT, updatedAt: null };
  }
  const parsedAccent = ProfileAccentSchema.safeParse(row.accent);
  return {
    accent: parsedAccent.success ? parsedAccent.data : DEFAULT_PROFILE_ACCENT,
    updatedAt: new Date(row.updated_at * 1000).toISOString(),
  };
}

async function invalidateConsentCachesIfNeeded(
  db: D1Database,
  config: HubConfig,
  touchedScopes: readonly ConsentScope[],
): Promise<void> {
  const keysToDelete: string[] = [];
  if (touchedScopes.includes('guest_chat_anon') && /^\d{17,20}$/.test(config.channels.lobby)) {
    keysToDelete.push(`guest:thread:${config.channels.lobby}`);
  }
  if (touchedScopes.includes('peek_messages') && /^\d{17,20}$/.test(config.channels.peek)) {
    keysToDelete.push(`peek:${config.channels.peek}`);
  }
  if (touchedScopes.includes('booster_wall') && /^\d{17,20}$/.test(config.discord.guildId)) {
    keysToDelete.push(`boosters:guild:${config.discord.guildId}`);
  }
  if (
    (touchedScopes.includes('song_and_game') || touchedScopes.includes('live_badge')) &&
    /^\d{17,20}$/.test(config.discord.guildId)
  ) {
    keysToDelete.push(`live:streams:${config.discord.guildId}`);
  }
  if (keysToDelete.length === 0) {
    return;
  }
  await db.batch(
    keysToDelete.map((key) => db.prepare('DELETE FROM cache_entries WHERE key = ?1').bind(key)),
  );
}

/** Handles `POST /api/consent`: grants or revokes a single privacy consent scope (N8). */
export async function handlePostConsent(
  options: PrivacyRouteOptions,
): Promise<{ ok: true; scope: ConsentScope; granted: boolean; consents: ConsentMap }> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requirePrivacySession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_consent',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: CONSENT_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: session.userId,
      detail: { route: 'POST /api/consent' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many privacy updates. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = ConsentUpdateRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid consent payload',
    });
  }

  const { scope, granted } = parsed.data;
  if (granted) {
    await db
      .prepare(
        `INSERT INTO consents (user_id, scope, granted_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(user_id, scope) DO UPDATE SET granted_at = excluded.granted_at`,
      )
      .bind(session.userId, scope, now)
      .run();
  } else {
    await db
      .prepare('DELETE FROM consents WHERE user_id = ?1 AND scope = ?2')
      .bind(session.userId, scope)
      .run();
  }

  await invalidateConsentCachesIfNeeded(db, options.config, [scope]);
  const consents = await loadUserConsents(db, session.userId);
  return { ok: true, scope, granted, consents };
}

/** Handles `GET /api/profile`: returns the signed-in member's profile accent and privacy switches. */
export async function handleGetProfile(
  options: PrivacyRouteOptions,
): Promise<MemberProfileResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requirePrivacySession(options, now, false);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_profile_get',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: PROFILE_READ_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const [profile, consents] = await Promise.all([
    loadUserProfile(db, session.userId),
    loadUserConsents(db, session.userId),
  ]);

  return MemberProfileResponseSchema.parse({
    accent: profile.accent,
    consents,
    updatedAt: profile.updatedAt,
  });
}

/** Handles `PUT /api/profile`: updates profile accent colour and/or privacy consent switches atomically. */
export async function handlePutProfile(
  options: PrivacyRouteOptions,
): Promise<MemberProfileResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requirePrivacySession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_profile_put',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: CONSENT_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many profile updates. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = ProfileUpdateRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid profile update payload',
    });
  }

  const statements: D1PreparedStatement[] = [];
  const touchedScopes: ConsentScope[] = [];

  if (parsed.data.accent !== undefined) {
    statements.push(
      db
        .prepare(
          `INSERT INTO profiles (user_id, accent, updated_at)
           VALUES (?1, ?2, ?3)
           ON CONFLICT(user_id) DO UPDATE SET
             accent = excluded.accent,
             updated_at = excluded.updated_at`,
        )
        .bind(session.userId, parsed.data.accent, now),
    );
  }

  if (parsed.data.consents) {
    for (const scope of CONSENT_SCOPES) {
      const value = parsed.data.consents[scope];
      if (value === undefined) {
        continue;
      }
      touchedScopes.push(scope);
      if (value) {
        statements.push(
          db
            .prepare(
              `INSERT INTO consents (user_id, scope, granted_at)
               VALUES (?1, ?2, ?3)
               ON CONFLICT(user_id, scope) DO UPDATE SET granted_at = excluded.granted_at`,
            )
            .bind(session.userId, scope, now),
        );
      } else {
        statements.push(
          db
            .prepare('DELETE FROM consents WHERE user_id = ?1 AND scope = ?2')
            .bind(session.userId, scope),
        );
      }
    }
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
  await invalidateConsentCachesIfNeeded(db, options.config, touchedScopes);

  const [profile, consents] = await Promise.all([
    loadUserProfile(db, session.userId),
    loadUserConsents(db, session.userId),
  ]);

  return MemberProfileResponseSchema.parse({
    accent: profile.accent,
    consents,
    updatedAt: profile.updatedAt,
  });
}

/** Handles `GET /api/me/export`: exports all stored D1 data owned by the signed-in user as JSON (N8). */
export async function handleExportMyData(options: PrivacyRouteOptions): Promise<MemberDataExport> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requirePrivacySession(options, now, false);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_me_export',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: EXPORT_LIMIT_PER_HOUR,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many export requests. Please try again later.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const [
    profile,
    consents,
    appealsRes,
    quotesRes,
    rsvpsRes,
    reportsRes,
    welcomeRes,
    lfgPostsRes,
    ideasRes,
    giveawayEntriesRes,
    birthdayRow,
    showcaseRes,
    songsRes,
    sessionCountRow,
  ] = await Promise.all([
    loadUserProfile(db, session.userId),
    loadUserConsents(db, session.userId),
    db
      .prepare(
        'SELECT id, body, status, created_at FROM appeals WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{ id: number; body: string; status: string; created_at: number }>(),
    db
      .prepare(
        'SELECT message_id, channel_id, content, hidden, created_at FROM quotes WHERE author_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{
        message_id: string;
        channel_id: string;
        content: string;
        hidden: number;
        created_at: number;
      }>(),
    db
      .prepare(
        'SELECT event_id, status, updated_at FROM event_rsvps WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{ event_id: string; status: string; updated_at: number }>(),
    db
      .prepare(
        'SELECT id, kind, status, body, public_note, created_at, updated_at FROM queue_items WHERE reporter_id = ?1 ORDER BY updated_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{
        id: number;
        kind: string;
        status: string;
        body: string;
        public_note: string | null;
        created_at: number;
        updated_at: number;
      }>(),
    db
      .prepare('SELECT step, done_at FROM welcome_progress WHERE user_id = ?1 ORDER BY done_at ASC')
      .bind(session.userId)
      .all<{ step: string; done_at: number }>(),
    db
      .prepare(
        'SELECT id, game, note, starts_at, slots, status, created_at FROM lfg_posts WHERE author_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{
        id: number;
        game: string;
        note: string | null;
        starts_at: number;
        slots: number;
        status: string;
        created_at: number;
      }>(),
    db
      .prepare(
        'SELECT id, title, body, status, created_at FROM ideas WHERE author_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{ id: number; title: string; body: string; status: string; created_at: number }>(),
    db
      .prepare(
        'SELECT giveaway_id, choice FROM giveaway_entries WHERE user_id = ?1 ORDER BY giveaway_id DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{ giveaway_id: number; choice: string | null }>(),
    db
      .prepare('SELECT day, month, public FROM birthdays WHERE user_id = ?1')
      .bind(session.userId)
      .first<{ day: number; month: number; public: number }>(),
    db
      .prepare(
        'SELECT id, kind, caption, url, status, created_at FROM showcase WHERE author_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{
        id: number;
        kind: string;
        caption: string;
        url: string | null;
        status: string;
        created_at: number;
      }>(),
    db
      .prepare(
        'SELECT id, title, artist, url, created_at FROM songs WHERE author_id = ?1 ORDER BY created_at DESC LIMIT 100',
      )
      .bind(session.userId)
      .all<{ id: number; title: string; artist: string; url: string; created_at: number }>(),
    db
      .prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?1')
      .bind(session.userId)
      .first<{ n: number }>(),
  ]);

  return MemberDataExportSchema.parse({
    userId: session.userId,
    exportedAt: new Date(now * 1000).toISOString(),
    profile,
    consents,
    appeals: (appealsRes.results ?? []).map((row) => ({
      id: row.id,
      body: row.body,
      status: row.status,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    quotes: (quotesRes.results ?? []).map((row) => ({
      messageId: row.message_id,
      channelId: row.channel_id,
      content: row.content,
      hidden: row.hidden !== 0,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    eventRsvps: (rsvpsRes.results ?? []).map((row) => ({
      eventId: row.event_id,
      status: row.status,
      updatedAt: new Date(row.updated_at * 1000).toISOString(),
    })),
    reports: (reportsRes.results ?? []).map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      body: row.body,
      publicNote: row.public_note ?? null,
      createdAt: new Date(row.created_at * 1000).toISOString(),
      updatedAt: new Date(row.updated_at * 1000).toISOString(),
    })),
    welcomeProgress: (welcomeRes.results ?? []).map((row) => ({
      step: row.step,
      doneAt: new Date(row.done_at * 1000).toISOString(),
    })),
    lfgPosts: (lfgPostsRes.results ?? []).map((row) => ({
      id: row.id,
      game: row.game,
      note: row.note ?? null,
      startsAt: new Date(row.starts_at * 1000).toISOString(),
      slots: row.slots,
      status: row.status,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    ideas: (ideasRes.results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      status: row.status,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    giveawayEntries: (giveawayEntriesRes.results ?? []).map((row) => ({
      giveawayId: row.giveaway_id,
      choice: row.choice ?? null,
    })),
    birthday: birthdayRow
      ? {
          day: Number(birthdayRow.day),
          month: Number(birthdayRow.month),
          public: Number(birthdayRow.public) === 1,
        }
      : null,
    showcaseItems: (showcaseRes.results ?? []).map((row) => ({
      id: row.id,
      kind: row.kind,
      caption: row.caption,
      url: row.url ?? null,
      status: row.status,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    songs: (songsRes.results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      artist: row.artist,
      url: row.url,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    activeSessionCount: Number(sessionCountRow?.n ?? 0),
  });
}

/**
 * Handles `DELETE /api/me` (N8, SECURITY.md §4.2 & §10):
 * Requires Origin + CSRF + fresh login (< 30 min), rate-limits to 3/day/user,
 * deletes ALL rows owned by the user across D1 tables, revokes all sessions,
 * invalidates cached member profile, writes an audit record, and clears `__Host-session`.
 */
export async function handleDeleteMyData(options: PrivacyRouteOptions): Promise<Response> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requirePrivacySession(options, now, true);

  if (!isSessionFresh(session, now)) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Fresh login required to delete your data',
    });
  }

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_me_delete',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: DELETE_LIMIT_PER_DAY,
    windowSeconds: 24 * 60 * 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many deletion requests. Please try again tomorrow.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  // Delete member's R2 showcase objects before deleting D1 rows (SECURITY.md §10).
  const showcaseKeys = await db
    .prepare('SELECT r2_key FROM showcase WHERE author_id = ?1 AND r2_key IS NOT NULL')
    .bind(session.userId)
    .all<{ r2_key: string }>();
  for (const row of showcaseKeys.results ?? []) {
    await deleteMediaObject(options.mediaBucket, row.r2_key);
  }

  const [consentsDel, profilesDel, appealsDel, quotesDel] = await db.batch([
    db.prepare('DELETE FROM consents WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM profiles WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM appeals WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM quotes WHERE author_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM event_rsvps WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM queue_items WHERE reporter_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM welcome_progress WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM lfg_joins WHERE user_id = ?1').bind(session.userId),
    db
      .prepare(
        'DELETE FROM lfg_joins WHERE post_id IN (SELECT id FROM lfg_posts WHERE author_id = ?1)',
      )
      .bind(session.userId),
    db.prepare('DELETE FROM lfg_posts WHERE author_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM idea_votes WHERE user_id = ?1').bind(session.userId),
    db
      .prepare(
        'DELETE FROM idea_votes WHERE idea_id IN (SELECT id FROM ideas WHERE author_id = ?1)',
      )
      .bind(session.userId),
    db.prepare('DELETE FROM ideas WHERE author_id = ?1').bind(session.userId),
    db
      .prepare('DELETE FROM motw_nominations WHERE nominator_id = ?1 OR nominee_id = ?1')
      .bind(session.userId),
    db
      .prepare('DELETE FROM motw_votes WHERE voter_id = ?1 OR nominee_id = ?1')
      .bind(session.userId),
    db.prepare('DELETE FROM motw_winners WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM giveaway_entries WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM birthdays WHERE user_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM showcase WHERE author_id = ?1').bind(session.userId),
    db.prepare('DELETE FROM song_votes WHERE user_id = ?1').bind(session.userId),
    db
      .prepare(
        'DELETE FROM song_votes WHERE song_id IN (SELECT id FROM songs WHERE author_id = ?1)',
      )
      .bind(session.userId),
    db.prepare('DELETE FROM songs WHERE author_id = ?1').bind(session.userId),
    db
      .prepare('DELETE FROM cache_entries WHERE key = ?1')
      .bind(`auth:member:${options.config.discord.guildId}:${session.userId}`),
    db
      .prepare('DELETE FROM cache_entries WHERE key = ?1')
      .bind(`quotes:public:${options.config.discord.guildId}`),
  ]);

  const sessionsDeleted = await revokeAllUserSessions(db, session.userId);
  await invalidateConsentCachesIfNeeded(db, options.config, [
    'guest_chat_anon',
    'peek_messages',
    'booster_wall',
    'song_and_game',
    'live_badge',
  ]);

  await recordAuditLog({
    db,
    actorId: session.userId,
    action: 'member_data_deleted',
    target: session.userId,
    detail: {
      consents: consentsDel?.meta.changes ?? 0,
      profiles: profilesDel?.meta.changes ?? 0,
      appeals: appealsDel?.meta.changes ?? 0,
      quotes: quotesDel?.meta.changes ?? 0,
      sessions: sessionsDeleted,
    },
    nowSeconds: () => now,
  });

  await recordSecurityEvent({
    db,
    kind: 'session_revoked',
    userId: session.userId,
    detail: { reason: 'member_data_deleted', sessionsDeleted },
    nowSeconds: () => now,
  });

  const clearCookie = serializeClearSecurityCookie('session', {
    environment: options.environment,
    isHttps: new URL(options.request.url).protocol === 'https:',
  });

  return new Response(
    JSON.stringify({
      ok: true,
      deleted: {
        consents: consentsDel?.meta.changes ?? 0,
        profiles: profilesDel?.meta.changes ?? 0,
        appeals: appealsDel?.meta.changes ?? 0,
        quotes: quotesDel?.meta.changes ?? 0,
        sessions: sessionsDeleted,
      },
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': clearCookie,
      },
    },
  );
}
