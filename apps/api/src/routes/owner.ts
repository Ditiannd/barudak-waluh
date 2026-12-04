import {
  BotRosterItemSchema,
  BotRosterResponseSchema,
  BotRosterUpdateRequestSchema,
  MAX_FORM_BODY_BYTES,
  OwnerFlagKeySchema,
  OwnerFlagResponseSchema,
  OwnerFlagUpdateRequestSchema,
  OwnerHealthResponseSchema,
  OwnerLinksResponseSchema,
  type BotRosterItem,
  type BotRosterResponse,
  type HubConfig,
  type OwnerFlagResponse,
  type OwnerHealthResponse,
  type OwnerLinksResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { FREE_TIER_LIMITS, QUOTA_WARNING_RATIO, checkD1Health } from '../lib/monitoring';
import { getShortLinkTotals } from './short-links';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();

export interface OwnerRouteOptions {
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

/**
 * GET /api/owner/health (`T-041` / `N3`, `TB-011` / `BW-12`):
 * Owner-only health, runtime flags, and free-tier quota telemetry snapshot (never exposes secrets).
 */
export async function handleGetOwnerHealth(
  options: OwnerRouteOptions,
): Promise<OwnerHealthResponse> {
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
    minimumRole: 'owner',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const since24h = now - 86_400;
  const [d1Health, flagsRes, activeSessRow, secRow, auditRow] = await Promise.all([
    checkD1Health(options.db),
    options.db.prepare('SELECT key, value FROM flags').all<{ key: string; value: string }>(),
    options.db
      .prepare(
        'SELECT COUNT(*) AS n FROM sessions WHERE idle_expires > ?1 AND absolute_expires > ?1',
      )
      .bind(now)
      .first<{ n: number }>(),
    options.db
      .prepare('SELECT COUNT(*) AS n FROM security_events WHERE created_at >= ?1')
      .bind(since24h)
      .first<{ n: number }>(),
    options.db
      .prepare('SELECT COUNT(*) AS n FROM audit_log WHERE created_at >= ?1')
      .bind(since24h)
      .first<{ n: number }>(),
  ]);

  const flagMap = new Map<string, boolean>();
  for (const row of flagsRes.results ?? []) {
    flagMap.set(row.key, row.value === 'true');
  }

  return OwnerHealthResponseSchema.parse({
    d1: d1Health.checks.d1,
    discordBotConfigured:
      typeof options.env.DISCORD_BOT_TOKEN === 'string' &&
      options.env.DISCORD_BOT_TOKEN.trim().length > 0,
    staffAlertWebhookConfigured:
      typeof options.env.WEBHOOK_STAFFALERT === 'string' &&
      options.env.WEBHOOK_STAFFALERT.trim().length > 0,
    flags: {
      guest_chat_closed: flagMap.get('guest_chat_closed') ?? false,
      read_only_mode: flagMap.get('read_only_mode') ?? false,
      welcome_auto_role: flagMap.get('welcome_auto_role') ?? options.config.welcome.autoRole,
      raid_lockdown_verify:
        flagMap.get('raid_lockdown_verify') ?? options.config.raid.allowVerificationLevelChange,
    },
    quota: {
      workerRequestsLimit: FREE_TIER_LIMITS.workerRequestsPerDay,
      warningRatio: QUOTA_WARNING_RATIO,
      activeSessions: Number(activeSessRow?.n ?? 0),
      securityEvents24h: Number(secRow?.n ?? 0),
      auditLogs24h: Number(auditRow?.n ?? 0),
    },
    checkedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * PUT /api/owner/flags/:key (`TB-011` / `BW-12`, `DESIGN.md` §6.2):
 * Owner-only runtime switch update with CSRF, `audit_log`, and `flag_changed` telemetry.
 */
export async function handlePutOwnerFlag(
  options: OwnerRouteOptions & { rawKey: string },
): Promise<OwnerFlagResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const parsedKey = OwnerFlagKeySchema.safeParse(options.rawKey);
  if (!parsedKey.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Unknown flag key' });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { user: actor } = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'owner',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const parsed = OwnerFlagUpdateRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid flag payload' });
  }

  const key = parsedKey.data;
  const serializedValue = parsed.data.value ? 'true' : 'false';
  await options.db
    .prepare(
      `INSERT INTO flags (key, value, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(key, serializedValue, actor.id, now)
    .run();

  if (key === 'guest_chat_closed' && SNOWFLAKE_RE.test(options.config.channels.lobby)) {
    await options.db
      .prepare('DELETE FROM cache_entries WHERE key = ?1')
      .bind(`guest:thread:${options.config.channels.lobby}`)
      .run();
  }

  await Promise.all([
    recordAuditLog({
      db: options.db,
      actorId: actor.id,
      action: 'owner_flag_updated',
      target: key,
      detail: { value: parsed.data.value },
      nowSeconds: () => now,
    }),
    recordSecurityEvent({
      db: options.db,
      kind: 'flag_changed',
      userId: actor.id,
      detail: { key, value: serializedValue },
      nowSeconds: () => now,
    }),
  ]);

  return OwnerFlagResponseSchema.parse({
    ok: true,
    key,
    value: parsed.data.value,
    updatedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * GET /api/owner/bots (`TB-011` / `BW-13`, `DESIGN.md` §6.2: staff view, owner edit):
 * Merges configured `hiddenMembers` bot list with D1 `bot_roster` metadata.
 */
export async function handleGetOwnerBots(options: OwnerRouteOptions): Promise<BotRosterResponse> {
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

  const rows = await options.db
    .prepare('SELECT name, purpose, link, hidden FROM bot_roster ORDER BY name ASC')
    .all<{ name: string; purpose: string | null; link: string | null; hidden: number }>();

  const byName = new Map<string, BotRosterItem>();
  for (const name of options.config.discord.hiddenMembers) {
    byName.set(name, { name, purpose: null, link: null, hidden: true });
  }
  for (const row of rows.results ?? []) {
    byName.set(row.name, {
      name: row.name,
      purpose: row.purpose ?? null,
      link: row.link ?? null,
      hidden: row.hidden !== 0,
    });
  }

  const bots = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  return BotRosterResponseSchema.parse({ bots });
}

/**
 * PUT /api/owner/bots (`TB-011` / `BW-13`, `DESIGN.md` §6.2):
 * Owner-only update of a bot's purpose and official https:// dashboard/help link.
 */
export async function handlePutOwnerBot(options: OwnerRouteOptions): Promise<BotRosterItem> {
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
    minimumRole: 'owner',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const parsed = BotRosterUpdateRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid bot roster payload',
    });
  }

  const purpose =
    parsed.data.purpose && parsed.data.purpose.length > 0 ? parsed.data.purpose : null;
  const link = parsed.data.link && parsed.data.link.length > 0 ? parsed.data.link : null;

  await options.db
    .prepare(
      `INSERT INTO bot_roster (name, purpose, link, hidden)
       VALUES (?1, ?2, ?3, 1)
       ON CONFLICT(name) DO UPDATE SET purpose = excluded.purpose, link = excluded.link`,
    )
    .bind(parsed.data.name, purpose, link)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: 'bot_roster_updated',
    target: parsed.data.name,
    detail: { hasPurpose: purpose !== null, hasLink: link !== null },
    nowSeconds: () => now,
  });

  return BotRosterItemSchema.parse({
    name: parsed.data.name,
    purpose,
    link,
    hidden: true,
  });
}

/**
 * GET /api/owner/links (`TB-011` / `BW-28`, `DESIGN.md` §6.3):
 * Owner-only aggregate short-link click counts per source.
 */
export async function handleGetOwnerLinks(options: OwnerRouteOptions): Promise<OwnerLinksResponse> {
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
    minimumRole: 'owner',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const totals = await getShortLinkTotals(options.db);
  return OwnerLinksResponseSchema.parse({ totals });
}
