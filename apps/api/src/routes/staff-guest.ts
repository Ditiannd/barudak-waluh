import {
  GUEST_SESSION_HASH_RE,
  GuestChatToggleRequestSchema,
  GuestChatToggleResponseSchema,
  GuestMuteRequestSchema,
  GuestMuteResponseSchema,
  MAX_FORM_BODY_BYTES,
  StaffDeleteMessageResponseSchema,
  StaffGuestChatStateResponseSchema,
  computeGuestMuteUntil,
  z,
  type GuestChatToggleResponse,
  type GuestMuteResponse,
  type HubConfig,
  type StaffDeleteMessageResponse,
  type StaffGuestChatStateResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { parseFlagBoolean, writeBooleanFlag } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const STAFF_GUEST_WRITE_LIMIT_PER_MIN = 30;
const textEncoder = new TextEncoder();
const AnyDiscordSuccessSchema = z.unknown();

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

async function enforceStaffWriteLimit(
  db: D1Database,
  env: Record<string, unknown>,
  actorId: string,
  route: string,
  now: number,
): Promise<void> {
  const rl = await consumeRateLimit({
    db,
    namespace: 'api_staff_guest_write',
    identifier: actorId,
    salt: dailySalt(env, now),
    limit: STAFF_GUEST_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: actorId,
      detail: { route },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many staff actions. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }
}

export interface StaffGuestRouteOptions {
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

async function invalidateGuestThreadCache(db: D1Database, config: HubConfig): Promise<void> {
  const lobbyId = config.channels.lobby;
  if (SNOWFLAKE_RE.test(lobbyId)) {
    await db
      .prepare('DELETE FROM cache_entries WHERE key = ?1')
      .bind(`guest:thread:${lobbyId}`)
      .run();
  }
}

/**
 * GET /api/staff/guest-chat (`TB-010` / `BW-11`):
 * Returns current `guest_chat_closed` switch state and recent guest messages with active mute status.
 */
export async function handleGetStaffGuestChat(
  options: StaffGuestRouteOptions,
): Promise<StaffGuestChatStateResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'staff',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const [flagRow, msgRows] = await Promise.all([
    options.db
      .prepare("SELECT value FROM flags WHERE key = 'guest_chat_closed'")
      .first<{ value: string }>(),
    options.db
      .prepare(
        `SELECT gm.message_id, gm.session_hash, gm.nickname, gm.created_at,
                CASE WHEN m.session_hash IS NOT NULL AND (m.until IS NULL OR m.until > ?1) THEN 1 ELSE 0 END AS is_muted
         FROM guest_messages gm
         LEFT JOIN guest_mutes m ON m.session_hash = gm.session_hash
         ORDER BY gm.created_at DESC
         LIMIT 30`,
      )
      .bind(now)
      .all<{
        message_id: string;
        session_hash: string;
        nickname: string;
        created_at: number;
        is_muted: number;
      }>(),
  ]);

  return StaffGuestChatStateResponseSchema.parse({
    closed: parseFlagBoolean(flagRow?.value),
    messages: (msgRows.results ?? []).map((row) => ({
      messageId: row.message_id,
      sessionHash: row.session_hash,
      nickname: row.nickname,
      createdAt: new Date(row.created_at * 1000).toISOString(),
      muted: row.is_muted === 1,
    })),
  });
}

/**
 * PUT /api/staff/guest-chat (`TB-010` / `BW-11`, `DESIGN.md` §6.2):
 * Opens or closes guest chat (`flags.guest_chat_closed`), logs to `audit_log` & `security_events`.
 */
export async function handleToggleGuestChat(
  options: StaffGuestRouteOptions,
): Promise<GuestChatToggleResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'staff',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  await enforceStaffWriteLimit(options.db, options.env, actor.id, 'PUT /api/staff/guest-chat', now);

  const parsed = GuestChatToggleRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid guest chat toggle payload',
    });
  }

  const nextValue = parsed.data.closed ? 'true' : 'false';
  await writeBooleanFlag(options.db, 'guest_chat_closed', parsed.data.closed, actor.id, now);

  await invalidateGuestThreadCache(options.db, options.config);

  await Promise.all([
    recordAuditLog({
      db: options.db,
      actorId: actor.id,
      action: 'guest_chat_toggled',
      target: 'guest_chat_closed',
      detail: { closed: parsed.data.closed },
      nowSeconds: () => now,
    }),
    recordSecurityEvent({
      db: options.db,
      kind: 'flag_changed',
      userId: actor.id,
      detail: { key: 'guest_chat_closed', value: nextValue },
      nowSeconds: () => now,
    }),
  ]);

  return GuestChatToggleResponseSchema.parse({
    ok: true,
    closed: parsed.data.closed,
    updatedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * POST /api/staff/guests/:hash/mute (`TB-010` / `BW-11`, `DESIGN.md` §6.2):
 * Mutes a guest session for `1h`, `24h`, or `permanent`, recording an audit row.
 */
export async function handleMuteGuestSession(
  options: StaffGuestRouteOptions & { rawSessionHash: string },
): Promise<GuestMuteResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const sessionHash = options.rawSessionHash.trim();
  if (!GUEST_SESSION_HASH_RE.test(sessionHash)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid guest session hash',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'staff',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  await enforceStaffWriteLimit(
    options.db,
    options.env,
    actor.id,
    'POST /api/staff/guests/:hash/mute',
    now,
  );

  const parsed = GuestMuteRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid mute duration (must be 1h, 24h, or permanent)',
    });
  }

  const untilUnix = computeGuestMuteUntil(parsed.data.duration, now);
  await options.db
    .prepare(
      `INSERT INTO guest_mutes (session_hash, until, by_user_id, created_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(session_hash) DO UPDATE SET until = excluded.until, by_user_id = excluded.by_user_id, created_at = excluded.created_at`,
    )
    .bind(sessionHash, untilUnix, actor.id, now)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: 'guest_session_muted',
    target: sessionHash.slice(0, 16),
    detail: { duration: parsed.data.duration, until: untilUnix },
    nowSeconds: () => now,
  });

  return GuestMuteResponseSchema.parse({
    ok: true,
    sessionHash,
    until: untilUnix !== null ? new Date(untilUnix * 1000).toISOString() : null,
  });
}

/**
 * POST /api/staff/messages/:id/delete (`TB-010` / `BW-11`, `DESIGN.md` §6.2):
 * Deletes a guest chat message from Discord (`#ruang-tamu`) and D1, invalidating the thread cache.
 */
export async function handleDeleteGuestMessage(
  options: StaffGuestRouteOptions & { rawMessageId: string },
): Promise<StaffDeleteMessageResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const messageId = options.rawMessageId.trim();
  if (!SNOWFLAKE_RE.test(messageId)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Message ID must be a valid Discord snowflake',
    });
  }

  const lobbyId = options.config.channels.lobby;
  const botToken =
    typeof options.env.DISCORD_BOT_TOKEN === 'string' ? options.env.DISCORD_BOT_TOKEN.trim() : '';
  if (!SNOWFLAKE_RE.test(lobbyId) || !botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Guest chat channel is not configured',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'staff',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  await enforceStaffWriteLimit(
    options.db,
    options.env,
    actor.id,
    'POST /api/staff/messages/:id/delete',
    now,
  );

  try {
    await discordFetch({
      path: `/channels/${lobbyId}/messages/${messageId}`,
      method: 'DELETE',
      auth: 'bot',
      botToken,
      includeAllowedMentions: false,
      auditLogReason: `[Staff ${actor.id}] Guest chat message deleted`,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
  } catch (err) {
    // If Discord already deleted the message (404), continue cleaning up D1 and cache.
    if (!(err instanceof DiscordApiError && err.status === 404)) {
      throw err;
    }
  }

  await options.db
    .prepare('DELETE FROM guest_messages WHERE message_id = ?1')
    .bind(messageId)
    .run();
  await invalidateGuestThreadCache(options.db, options.config);

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: 'guest_message_deleted',
    target: messageId,
    detail: { channelId: lobbyId },
    nowSeconds: () => now,
  });

  return StaffDeleteMessageResponseSchema.parse({
    ok: true,
    messageId,
  });
}
