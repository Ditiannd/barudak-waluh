import {
  CachedRaidSnapshotSchema,
  DiscordGuildMembersListSchema,
  DiscordGuildVerificationSchema,
  MAX_FORM_BODY_BYTES,
  RaidLockdownRequestSchema,
  RaidLockdownResponseSchema,
  RaidStateResponseSchema,
  evaluateRaidSnapshot,
  type CachedRaidSnapshot,
  type HubConfig,
  type RaidLastAction,
  type RaidLockdownResponse,
  type RaidStateResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { isSessionFresh } from '../auth/sessions';
import { DiscordApiError, discordFetch } from '../discord/client';
import { sendStaffAlert } from '../lib/alerts';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { readBooleanFlag, writeBooleanFlag } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

export const RAID_STATE_CACHE_KEY = 'raid:state';
const RAID_STATE_TTL_SECONDS = 600;
const RAID_ALERT_DEDUPE_SECONDS = 600;
const RAID_LOCKDOWN_LIMIT_PER_MIN = 10;
const DEFAULT_LOCKDOWN_VERIFICATION_LEVEL = 3;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

export interface RaidRouteOptions {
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

export interface RunRaidCheckOptions {
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database;
  appVersion: string;
  nowSeconds: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

function getBotToken(env: Record<string, unknown>): string | null {
  const token = env.DISCORD_BOT_TOKEN;
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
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

async function readFlagBoolean(db: D1Database, key: string): Promise<boolean> {
  return (await readBooleanFlag(db, key)) === true;
}

async function setFlagBoolean(
  db: D1Database,
  key: string,
  enabled: boolean,
  actorId: string,
  now: number,
): Promise<void> {
  await writeBooleanFlag(db, key, enabled, actorId, now);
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

function parseLastRaidAction(row: {
  actor_id: string;
  action: string;
  detail: string | null;
  created_at: number;
}): RaidLastAction | null {
  if (!row.detail) {
    return null;
  }
  try {
    const parsed = JSON.parse(row.detail) as Record<string, unknown>;
    return {
      action: row.action,
      previousValue: String(parsed.previousValue ?? ''),
      newValue: String(parsed.newValue ?? ''),
      reason: String(parsed.reason ?? ''),
      actorId: row.actor_id,
      createdAt: row.created_at,
    };
  } catch {
    return null;
  }
}

/**
 * 5-minute scheduled raid check (`TB-023` / `BW-33`):
 * Lists recent guild members via `discordFetch()`, evaluates join-spike and young-account
 * thresholds (excluding bots), caches the latest snapshot in D1, and sends a deduplicated
 * staff alert when thresholds are crossed.
 */
export async function runRaidCheck(
  options: RunRaidCheckOptions,
): Promise<CachedRaidSnapshot | null> {
  const botToken = getBotToken(options.env);
  if (!botToken || !SNOWFLAKE_RE.test(options.config.discord.guildId)) {
    return null;
  }

  const membersRes = await discordFetch({
    path: `/guilds/${options.config.discord.guildId}/members?limit=1000`,
    auth: 'bot',
    botToken,
    schema: DiscordGuildMembersListSchema,
    userAgentUrl: options.config.site.url,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const snapshot = evaluateRaidSnapshot(membersRes.data, options.config.raid, options.nowSeconds);

  await options.db
    .prepare(
      `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         fetched_at = excluded.fetched_at,
         ttl_seconds = excluded.ttl_seconds`,
    )
    .bind(
      RAID_STATE_CACHE_KEY,
      JSON.stringify(snapshot),
      options.nowSeconds,
      RAID_STATE_TTL_SECONDS,
    )
    .run();

  if (snapshot.alertActive) {
    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      kind: 'raid_detected',
      severity: 'critical',
      summary: `Raid threshold exceeded: ${snapshot.recentJoins} joins in ${options.config.raid.windowMinutes}m (${snapshot.youngAccounts} young accounts).`,
      detail: {
        recentJoins: snapshot.recentJoins,
        youngAccounts: snapshot.youngAccounts,
        reasons: snapshot.reasons,
      },
      dedupeWindowSeconds: RAID_ALERT_DEDUPE_SECONDS,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: () => options.nowSeconds,
    });
  }

  return snapshot;
}

/**
 * GET /api/staff/raid (`TB-023` / `BW-33`):
 * Returns cached raid detector state, guest chat status, verification-level toggle capability,
 * and the most recent lockdown action (with previousValue for undo).
 */
export async function handleGetStaffRaid(options: RaidRouteOptions): Promise<RaidStateResponse> {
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

  const [cacheRow, guestChatClosed, verifyFlag, lastAuditRow] = await Promise.all([
    options.db
      .prepare('SELECT value FROM cache_entries WHERE key = ?1')
      .bind(RAID_STATE_CACHE_KEY)
      .first<{ value: string }>(),
    readFlagBoolean(options.db, 'guest_chat_closed'),
    readFlagBoolean(options.db, 'raid_lockdown_verify'),
    options.db
      .prepare(
        `SELECT actor_id, action, detail, created_at
         FROM audit_log
         WHERE action LIKE 'raid_lockdown_%'
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
      )
      .first<{ actor_id: string; action: string; detail: string | null; created_at: number }>(),
  ]);

  let cached: CachedRaidSnapshot | null = null;
  if (cacheRow?.value) {
    try {
      const parsed = CachedRaidSnapshotSchema.safeParse(JSON.parse(cacheRow.value));
      if (parsed.success) {
        cached = parsed.data;
      }
    } catch {
      cached = null;
    }
  }

  const verificationLevelChangeEnabled =
    options.config.raid.allowVerificationLevelChange && verifyFlag;

  return RaidStateResponseSchema.parse({
    status: cached ? (cached.alertActive ? 'alert' : 'normal') : 'unavailable',
    checkedAt: cached ? cached.checkedAt : null,
    recentJoins: cached ? cached.recentJoins : 0,
    youngAccounts: cached ? cached.youngAccounts : 0,
    windowMinutes: options.config.raid.windowMinutes,
    thresholds: {
      joinsInWindow: options.config.raid.joinsInWindow,
      youngAccountDays: options.config.raid.youngAccountDays,
      youngAccountCount: options.config.raid.youngAccountCount,
    },
    reasons: cached ? cached.reasons : [],
    guestChatClosed,
    verificationLevelChangeEnabled,
    lastAction: lastAuditRow ? parseLastRaidAction(lastAuditRow) : null,
  });
}

async function applyVerificationLevelAction(options: {
  action: 'raise_verification' | 'restore_verification';
  reason: string;
  targetVerificationLevel?: number | undefined;
  actorId: string;
  now: number;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<{ previousValue: string; newValue: string; verificationLevel: number }> {
  const verifyFlag = await readFlagBoolean(options.db, 'raid_lockdown_verify');
  if (!options.config.raid.allowVerificationLevelChange || !verifyFlag) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Verification level changes are disabled by configuration',
    });
  }
  const botToken = getBotToken(options.env);
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Discord bot token is not configured',
    });
  }

  try {
    const guildRes = await discordFetch({
      path: `/guilds/${options.config.discord.guildId}`,
      auth: 'bot',
      botToken,
      schema: DiscordGuildVerificationSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });

    const previousLevel = guildRes.data.verification_level;
    const nextLevel =
      options.targetVerificationLevel ??
      (options.action === 'raise_verification' ? DEFAULT_LOCKDOWN_VERIFICATION_LEVEL : 1);

    await discordFetch({
      path: `/guilds/${options.config.discord.guildId}`,
      method: 'PATCH',
      auth: 'bot',
      botToken,
      body: { verification_level: nextLevel },
      includeAllowedMentions: false,
      auditLogReason: `Barudak Waluh raid lockdown by ${options.actorId}: ${options.reason}`,
      schema: DiscordGuildVerificationSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });

    await Promise.all([
      recordAuditLog({
        db: options.db,
        actorId: options.actorId,
        action: 'raid_lockdown_verification',
        target: options.config.discord.guildId,
        detail: {
          previousValue: String(previousLevel),
          newValue: String(nextLevel),
          reason: options.reason,
        },
        nowSeconds: () => options.now,
      }),
      recordSecurityEvent({
        db: options.db,
        kind: 'mod_action_high_impact',
        userId: options.actorId,
        detail: {
          action: options.action,
          previousValue: String(previousLevel),
          newValue: String(nextLevel),
        },
        nowSeconds: () => options.now,
      }),
    ]);

    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      kind: 'mod_action_high_impact',
      severity: 'warning',
      summary: `Actor ${options.actorId} changed guild verification_level (${previousLevel} -> ${nextLevel}).`,
      detail: {
        action: options.action,
        previousValue: String(previousLevel),
        newValue: String(nextLevel),
      },
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: () => options.now,
    }).catch(() => {
      // Alert delivery failure must never fail an already-committed Discord guild update.
    });

    return {
      previousValue: String(previousLevel),
      newValue: String(nextLevel),
      verificationLevel: nextLevel,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (err instanceof DiscordApiError) {
      throw new AppError({
        status: 502,
        code: 'UPSTREAM_ERROR',
        message: 'Discord rejected the guild verification level update',
      });
    }
    throw err;
  }
}

/**
 * POST /api/staff/raid/lockdown (`TB-023` / `BW-33`):
 * Executes an undoable, audited lockdown action (close/reopen guest chat, or optionally
 * raise/restore guild verification level when explicitly enabled).
 */
export async function handlePostStaffRaidLockdown(
  options: RaidRouteOptions,
): Promise<RaidLockdownResponse> {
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
    minimumRole: 'staff',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_staff_raid_lockdown',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: RAID_LOCKDOWN_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/staff/raid/lockdown' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many lockdown actions. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const rawBody = await readBoundedJson(options.request);
  const parsed = RaidLockdownRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid raid lockdown payload',
    });
  }

  const { action, reason, targetVerificationLevel } = parsed.data;
  const verifyFlag = await readFlagBoolean(options.db, 'raid_lockdown_verify');
  const verificationEnabled = options.config.raid.allowVerificationLevelChange && verifyFlag;

  if (action === 'close_guest_chat' || action === 'reopen_guest_chat') {
    const previousClosed = await readFlagBoolean(options.db, 'guest_chat_closed');
    const nextClosed = action === 'close_guest_chat';
    await setFlagBoolean(options.db, 'guest_chat_closed', nextClosed, authorized.user.id, now);
    await invalidateGuestThreadCache(options.db, options.config);

    const previousValue = previousClosed ? 'closed' : 'open';
    const newValue = nextClosed ? 'closed' : 'open';

    await Promise.all([
      recordAuditLog({
        db: options.db,
        actorId: authorized.user.id,
        action: 'raid_lockdown_guest_chat',
        target: 'guest_chat_closed',
        detail: { previousValue, newValue, reason },
        nowSeconds: () => now,
      }),
      recordSecurityEvent({
        db: options.db,
        kind: 'flag_changed',
        userId: authorized.user.id,
        detail: { key: 'guest_chat_closed', previousValue, newValue, source: 'raid_lockdown' },
        nowSeconds: () => now,
      }),
    ]);

    return RaidLockdownResponseSchema.parse({
      action,
      previousValue,
      newValue,
      guestChatClosed: nextClosed,
      verificationLevel: null,
      manualStepsRequired: !verificationEnabled,
      auditLogged: true,
    });
  }

  if (!isSessionFresh(authorized.session, now)) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Fresh login required for guild verification level changes',
    });
  }

  const verifyResult = await applyVerificationLevelAction({
    action,
    reason,
    targetVerificationLevel,
    actorId: authorized.user.id,
    now,
    config: options.config,
    env: options.env,
    db: options.db,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });
  const guestChatClosed = await readFlagBoolean(options.db, 'guest_chat_closed');

  return RaidLockdownResponseSchema.parse({
    action,
    previousValue: verifyResult.previousValue,
    newValue: verifyResult.newValue,
    guestChatClosed,
    verificationLevel: verifyResult.verificationLevel,
    manualStepsRequired: false,
    auditLogged: true,
  });
}
