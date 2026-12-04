import {
  MAX_FORM_BODY_BYTES,
  WELCOME_STEPS,
  WelcomePatchRequestSchema,
  WelcomeStateResponseSchema,
  z,
  type HubConfig,
  type WelcomeStateResponse,
  type WelcomeStep,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { readBooleanFlag } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const WELCOME_PATCH_LIMIT_PER_MIN = 20;
const textEncoder = new TextEncoder();
const AnyDiscordSuccessSchema = z.unknown();

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

export interface WelcomeRouteOptions {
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

async function isAutoRoleEnabled(db: D1Database, config: HubConfig): Promise<boolean> {
  const flag = await readBooleanFlag(db, 'welcome_auto_role');
  if (flag !== null) {
    return flag;
  }
  return config.welcome.autoRole;
}

function hasSelfAssignRole(memberRoles: readonly string[], config: HubConfig): boolean {
  const reserved = new Set<string>([
    config.discord.guildId,
    config.discord.roleIds.customer,
    config.discord.roleIds.serverBot,
  ]);
  return memberRoles.some((roleId) => !reserved.has(roleId));
}

async function loadProgressMap(db: D1Database, userId: string): Promise<Map<WelcomeStep, number>> {
  const rows = await db
    .prepare('SELECT step, done_at FROM welcome_progress WHERE user_id = ?1')
    .bind(userId)
    .all<{ step: string; done_at: number }>();
  const map = new Map<WelcomeStep, number>();
  for (const row of rows.results) {
    if ((WELCOME_STEPS as readonly string[]).includes(row.step)) {
      map.set(row.step as WelcomeStep, row.done_at);
    }
  }
  return map;
}

async function buildWelcomeState(options: {
  db: D1Database;
  config: HubConfig;
  userId: string;
  memberRoles: readonly string[];
  now: number;
  customerRoleGrantedOverride?: boolean | undefined;
}): Promise<WelcomeStateResponse> {
  const progress = await loadProgressMap(options.db, options.userId);
  if (!progress.has('pick_role') && hasSelfAssignRole(options.memberRoles, options.config)) {
    await options.db
      .prepare(
        `INSERT INTO welcome_progress (user_id, step, done_at)
         VALUES (?1, 'pick_role', ?2)
         ON CONFLICT(user_id, step) DO NOTHING`,
      )
      .bind(options.userId, options.now)
      .run();
    progress.set('pick_role', options.now);
  }

  const autoRoleEnabled = await isAutoRoleEnabled(options.db, options.config);
  const customerRoleId = options.config.discord.roleIds.customer;
  const customerRoleGranted =
    options.customerRoleGrantedOverride ??
    (SNOWFLAKE_RE.test(customerRoleId) && options.memberRoles.includes(customerRoleId));

  const steps = WELCOME_STEPS.map((step) => {
    const doneAt = progress.get(step) ?? null;
    return {
      step,
      done: doneAt !== null,
      doneAt,
      mode: step === 'pick_role' ? ('auto' as const) : ('self' as const),
    };
  });

  return WelcomeStateResponseSchema.parse({
    steps,
    completedCount: steps.filter((s) => s.done).length,
    totalCount: WELCOME_STEPS.length,
    autoRoleEnabled,
    customerRoleGranted,
  });
}

/**
 * GET /api/welcome (`TB-024` / `BW-32`):
 * Returns the authenticated member's 4-step welcome checklist, auto-detecting `pick_role`
 * from their live Discord guild roles.
 */
export async function handleGetWelcome(
  options: WelcomeRouteOptions,
): Promise<WelcomeStateResponse> {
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
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  return buildWelcomeState({
    db: options.db,
    config: options.config,
    userId: authorized.user.id,
    memberRoles: authorized.user.roles,
    now,
  });
}

/**
 * PATCH /api/welcome (`TB-024` / `BW-32`):
 * Updates a self-reportable welcome step (`read_rules`, `say_hi`, `join_voice`).
 * When `read_rules` is completed and `welcome.autoRole` (or `welcome_auto_role` flag) is on,
 * grants the configured Customer role via Discord REST and records an audit row.
 */
export async function handlePatchWelcome(
  options: WelcomeRouteOptions,
): Promise<WelcomeStateResponse> {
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
    namespace: 'api_welcome_patch',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: WELCOME_PATCH_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'PATCH /api/welcome' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many checklist updates. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = WelcomePatchRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid welcome checklist payload',
    });
  }

  const { step, done } = parsed.data;
  if (done) {
    await options.db
      .prepare(
        `INSERT INTO welcome_progress (user_id, step, done_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(user_id, step) DO UPDATE SET done_at = excluded.done_at`,
      )
      .bind(authorized.user.id, step, now)
      .run();
  } else {
    await options.db
      .prepare('DELETE FROM welcome_progress WHERE user_id = ?1 AND step = ?2')
      .bind(authorized.user.id, step)
      .run();
  }

  let customerGrantedNow = false;
  if (step === 'read_rules' && done) {
    const autoRoleEnabled = await isAutoRoleEnabled(options.db, options.config);
    const customerRoleId = options.config.discord.roleIds.customer;
    const botToken = getBotToken(options.env);
    const alreadyHasCustomer =
      SNOWFLAKE_RE.test(customerRoleId) && authorized.user.roles.includes(customerRoleId);

    if (autoRoleEnabled && SNOWFLAKE_RE.test(customerRoleId) && !alreadyHasCustomer && botToken) {
      try {
        await discordFetch({
          path: `/guilds/${options.config.discord.guildId}/members/${authorized.user.id}/roles/${customerRoleId}`,
          method: 'PUT',
          auth: 'bot',
          botToken,
          includeAllowedMentions: false,
          auditLogReason: 'Barudak Waluh welcome auto-role after read_rules',
          schema: AnyDiscordSuccessSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        });
        customerGrantedNow = true;
        await options.db
          .prepare('DELETE FROM cache_entries WHERE key = ?1')
          .bind(`auth:member:${options.config.discord.guildId}:${authorized.user.id}`)
          .run();
        await recordAuditLog({
          db: options.db,
          actorId: authorized.user.id,
          action: 'welcome_auto_role_granted',
          target: customerRoleId,
          detail: { step: 'read_rules' },
          nowSeconds: () => now,
        });
      } catch (err) {
        if (!(err instanceof DiscordApiError)) {
          throw err;
        }
      }
    }
  }

  return buildWelcomeState({
    db: options.db,
    config: options.config,
    userId: authorized.user.id,
    memberRoles: authorized.user.roles,
    now,
    customerRoleGrantedOverride: customerGrantedNow ? true : undefined,
  });
}
