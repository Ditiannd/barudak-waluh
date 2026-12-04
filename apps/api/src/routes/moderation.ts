import {
  MAX_FORM_BODY_BYTES,
  ModerationActionRecordSchema,
  ModerationActionRequestSchema,
  ModerationActionResponseSchema,
  ModerationActionsListResponseSchema,
  z,
  type HubConfig,
  type ModerationActionRequest,
  type ModerationActionResponse,
  type ModerationActionsListResponse,
} from '@barudak-waluh/shared';
import { assertCanModerateTarget, requireAuthorizedUser } from '../auth/guards';
import { fetchLiveMemberProfile } from '../auth/oauth';
import { isSessionFresh } from '../auth/sessions';
import { discordFetch } from '../discord/client';
import { sendStaffAlert } from '../lib/alerts';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const MOD_READ_LIMIT_PER_MIN = 60;
const MOD_WRITE_LIMIT_PER_MIN = 10;
const MOD_LIST_LIMIT = 50;
const textEncoder = new TextEncoder();
const AnyDiscordSuccessSchema = z.unknown();

export interface ModerationRouteOptions {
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

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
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

async function callDiscordModerationApi(options: {
  guildId: string;
  botToken: string;
  actorId: string;
  payload: ModerationActionRequest;
  nowSeconds: number;
  siteUrl: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  const { guildId, botToken, actorId, payload, nowSeconds, siteUrl, appVersion } = options;
  const auditReason = `[By ${actorId}] ${payload.reason}`.slice(0, 450);

  if (payload.action === 'timeout') {
    const untilIso = new Date((nowSeconds + (payload.durationSeconds ?? 60)) * 1000).toISOString();
    await discordFetch({
      path: `/guilds/${guildId}/members/${payload.targetUserId}`,
      method: 'PATCH',
      auth: 'bot',
      botToken,
      body: { communication_disabled_until: untilIso },
      includeAllowedMentions: false,
      auditLogReason: auditReason,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: siteUrl,
      appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return;
  }

  if (payload.action === 'kick') {
    await discordFetch({
      path: `/guilds/${guildId}/members/${payload.targetUserId}`,
      method: 'DELETE',
      auth: 'bot',
      botToken,
      includeAllowedMentions: false,
      auditLogReason: auditReason,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: siteUrl,
      appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return;
  }

  if (payload.action === 'ban') {
    await discordFetch({
      path: `/guilds/${guildId}/bans/${payload.targetUserId}`,
      method: 'PUT',
      auth: 'bot',
      botToken,
      body: { delete_message_seconds: payload.deleteMessageSeconds ?? 0 },
      includeAllowedMentions: false,
      auditLogReason: auditReason,
      schema: AnyDiscordSuccessSchema,
      userAgentUrl: siteUrl,
      appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return;
  }

  await discordFetch({
    path: `/guilds/${guildId}/bans/${payload.targetUserId}`,
    method: 'DELETE',
    auth: 'bot',
    botToken,
    includeAllowedMentions: false,
    auditLogReason: auditReason,
    schema: AnyDiscordSuccessSchema,
    userAgentUrl: siteUrl,
    appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });
}

/**
 * GET /api/staff/mod-actions (`T-027` / `H1`, `T-028` / `H2`):
 * Enforces live 60 s Discord role check (`minimumRole: 'staff'`) and returns recent `mod_actions` rows.
 */
export async function handleGetModActions(
  options: ModerationRouteOptions,
): Promise<ModerationActionsListResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user } = await requireAuthorizedUser({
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

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_staff_mod_read',
    identifier: user.id,
    salt: dailySalt(options.env, now),
    limit: MOD_READ_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: user.id,
      detail: { route: 'GET /api/staff/mod-actions' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const url = new URL(options.request.url);
  const targetFilter = url.searchParams.get('targetUserId')?.trim();
  if (targetFilter && !SNOWFLAKE_RE.test(targetFilter)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'targetUserId must be a valid Discord snowflake',
    });
  }

  type ModActionRow = {
    id: number;
    actor_id: string;
    target_id: string;
    action: string;
    reason: string;
    created_at: number;
  };

  const rows = targetFilter
    ? await options.db
        .prepare(
          'SELECT id, actor_id, target_id, action, reason, created_at FROM mod_actions WHERE target_id = ?1 ORDER BY id DESC LIMIT ?2',
        )
        .bind(targetFilter, MOD_LIST_LIMIT)
        .all<ModActionRow>()
    : await options.db
        .prepare(
          'SELECT id, actor_id, target_id, action, reason, created_at FROM mod_actions ORDER BY id DESC LIMIT ?1',
        )
        .bind(MOD_LIST_LIMIT)
        .all<ModActionRow>();

  return ModerationActionsListResponseSchema.parse({
    actions: (rows.results ?? []).map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      targetId: row.target_id,
      action: row.action,
      reason: row.reason,
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
  });
}

/**
 * POST /api/staff/mod-actions (`T-027` / `H1`, `T-028` / `H2`):
 * Executes an audited Discord moderation action (timeout, kick, ban, unban) with live role check,
 * CSRF & Origin verification, mandatory reason, self/owner/hierarchy protection, fresh login on ban/unban,
 * and permanent `mod_actions` + `audit_log` rows.
 */
export async function handleExecuteModAction(
  options: ModerationRouteOptions,
): Promise<ModerationActionResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const guildId = options.config.discord.guildId;
  const botToken =
    typeof options.env.DISCORD_BOT_TOKEN === 'string' ? options.env.DISCORD_BOT_TOKEN.trim() : '';
  if (!SNOWFLAKE_RE.test(guildId) || !botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Moderation service is not configured',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { session, user: actor } = await requireAuthorizedUser({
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
    namespace: 'api_staff_mod_write',
    identifier: actor.id,
    salt: dailySalt(options.env, now),
    limit: MOD_WRITE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: actor.id,
      detail: { route: 'POST /api/staff/mod-actions' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many moderation actions. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = ModerationActionRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid moderation request payload',
    });
  }
  const payload = parsed.data;

  // High-impact actions (`ban`, `unban`) require a fresh login (< 30 min, SECURITY.md §4.2).
  if ((payload.action === 'ban' || payload.action === 'unban') && !isSessionFresh(session, now)) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Fresh login required for ban or unban actions',
    });
  }

  // Resolve target's live role from Discord before enforcing hierarchy (never trust client).
  const target = await fetchLiveMemberProfile({
    userId: payload.targetUserId,
    config: options.config,
    botToken,
    db: options.db,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  await assertCanModerateTarget({
    actor,
    targetUserId: payload.targetUserId,
    targetRole: target.role,
    action: payload.action,
    staffCanBan: options.config.discord.staffCanBan,
    db: options.db,
    nowSeconds: () => now,
  });

  await callDiscordModerationApi({
    guildId,
    botToken,
    actorId: actor.id,
    payload,
    nowSeconds: now,
    siteUrl: options.config.site.url,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const insertResult = await options.db
    .prepare(
      'INSERT INTO mod_actions (actor_id, target_id, action, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5)',
    )
    .bind(actor.id, payload.targetUserId, payload.action, payload.reason, now)
    .run();
  const insertedId = Number(insertResult.meta.last_row_id ?? 1);

  await options.db
    .prepare('DELETE FROM cache_entries WHERE key = ?1')
    .bind(`auth:member:${guildId}:${payload.targetUserId}`)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: `mod_${payload.action}`,
    target: payload.targetUserId,
    detail: {
      modActionId: insertedId,
      reason: payload.reason,
      durationSeconds: payload.durationSeconds,
      deleteMessageSeconds: payload.deleteMessageSeconds,
    },
    nowSeconds: () => now,
  });

  if (payload.action === 'ban' || payload.action === 'unban') {
    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      severity: 'warning',
      kind: 'mod_action_high_impact',
      summary: `Actor ${actor.id} executed ${payload.action} on ${payload.targetUserId}.`,
      detail: {
        actorId: actor.id,
        modActionId: insertedId,
        action: payload.action,
        targetId: payload.targetUserId,
      },
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: () => now,
    }).catch(() => {
      // Alert delivery failure must never fail an already-committed Discord moderation action.
    });
  }

  const record = ModerationActionRecordSchema.parse({
    id: insertedId,
    actorId: actor.id,
    targetId: payload.targetUserId,
    action: payload.action,
    reason: payload.reason,
    createdAt: new Date(now * 1000).toISOString(),
  });

  return ModerationActionResponseSchema.parse({
    ok: true,
    record,
  });
}
