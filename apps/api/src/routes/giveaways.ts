import {
  CreateGiveawayRequestSchema,
  EnterGiveawayRequestSchema,
  GIVEAWAY_OPTION_MAX_CHARS,
  GIVEAWAY_RETENTION_SECONDS,
  GIVEAWAY_TITLE_MAX_CHARS,
  GiveawayDrawRecordSchema,
  GiveawayItemSchema,
  GiveawayMutationResponseSchema,
  GiveawaysListResponseSchema,
  MAX_FORM_BODY_BYTES,
  buildGiveawayDiscordComponents,
  buildInteractionMessageResponse,
  drawCryptographicWinners,
  getInteractionActorId,
  sanitizeGiveawayText,
  z,
  type DiscordInteractionPayload,
  type DiscordInteractionResponse,
  type GiveawayDrawRecord,
  type GiveawayItem,
  type GiveawayMutationResponse,
  type GiveawaysListResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { resolveAuthenticatedSession } from '../auth/sessions';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const GIVEAWAYS_LIST_LIMIT = 30;
const DiscordMessageResponseSchema = z.object({ id: z.string().regex(SNOWFLAKE_RE) });

export interface GiveawaysRouteOptions {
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

interface GiveawayRow {
  id: number;
  kind: string;
  title: string;
  options: string | null;
  winners: number | null;
  required_role_id: string | null;
  ends_at: number;
  message_id: string | null;
  status: string;
  result_json: string | null;
  created_by: string;
  created_at: number;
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

function parseGiveawayId(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid giveaway ID' });
  }
  return parsed;
}

function parseOptionsJson(raw: string | null): string[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : null;
  } catch {
    return null;
  }
}

function parseDrawResult(raw: string | null): GiveawayDrawRecord | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = GiveawayDrawRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function hydrateGiveawayItem(
  db: D1Database,
  row: GiveawayRow,
  viewerId: string | null,
): Promise<GiveawayItem> {
  const options = parseOptionsJson(row.options);
  const [countRow, myRow, choiceRows] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?1')
      .bind(row.id)
      .first<{ n: number }>(),
    viewerId
      ? db
          .prepare('SELECT choice FROM giveaway_entries WHERE giveaway_id = ?1 AND user_id = ?2')
          .bind(row.id, viewerId)
          .first<{ choice: string | null }>()
      : Promise.resolve(null),
    row.kind === 'poll'
      ? db
          .prepare(
            'SELECT choice, COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?1 GROUP BY choice',
          )
          .bind(row.id)
          .all<{ choice: string | null; n: number }>()
      : Promise.resolve({ results: [] as Array<{ choice: string | null; n: number }> }),
  ]);

  let optionCounts: Record<string, number> | null = null;
  if (row.kind === 'poll' && options) {
    optionCounts = Object.fromEntries(options.map((opt) => [opt, 0]));
    for (const c of choiceRows.results ?? []) {
      if (c.choice && c.choice in optionCounts) {
        optionCounts[c.choice] = Number(c.n ?? 0);
      }
    }
  }

  return GiveawayItemSchema.parse({
    id: row.id,
    kind: row.kind === 'poll' ? 'poll' : 'giveaway',
    title: row.title,
    options,
    optionCounts,
    winners: row.winners ?? null,
    requiredRoleId: row.required_role_id ?? null,
    endsAt: row.ends_at,
    status: row.status === 'closed' ? 'closed' : 'open',
    entrantCount: Number(countRow?.n ?? 0),
    enteredByMe: myRow !== null,
    myChoice: myRow?.choice ?? null,
    drawResult: parseDrawResult(row.result_json),
    createdBy: row.created_by,
    createdAt: row.created_at,
  });
}

async function postGiveawayChannelMessage(options: {
  config: HubConfig;
  env: Record<string, unknown>;
  content: string;
  components?: unknown;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<string | null> {
  const channelId = options.config.channels.giveaways;
  const botToken = getBotToken(options.env);
  if (!SNOWFLAKE_RE.test(channelId) || !botToken) {
    return null;
  }
  try {
    const res = await discordFetch({
      path: `/channels/${channelId}/messages`,
      method: 'POST',
      auth: 'bot',
      botToken,
      body: {
        content: options.content,
        allowed_mentions: { parse: [] },
        ...(options.components ? { components: options.components } : {}),
      },
      includeAllowedMentions: true,
      schema: DiscordMessageResponseSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    return res.data.id;
  } catch (err) {
    if (!(err instanceof DiscordApiError)) {
      throw err;
    }
    return null;
  }
}

/**
 * Closes a giveaway/poll and performs an unbiased cryptographic draw (`crypto.getRandomValues`)
 * for giveaways, recording `result_json`, `audit_log`, and posting the announcement.
 */
async function finalizeGiveawayCore(options: {
  db: D1Database;
  row: GiveawayRow;
  actorId: string;
  rerolled: boolean;
  now: number;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<GiveawayDrawRecord> {
  const entries = await options.db
    .prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?1')
    .bind(options.row.id)
    .all<{ user_id: string }>();
  const entrantIds = (entries.results ?? []).map((e) => e.user_id);

  const winners =
    options.row.kind === 'giveaway'
      ? drawCryptographicWinners(entrantIds, options.row.winners ?? 1)
      : [];

  const drawRecord: GiveawayDrawRecord = {
    entrantCount: entrantIds.length,
    winners,
    drawnAt: options.now,
    rerolled: options.rerolled,
  };

  await options.db
    .prepare("UPDATE giveaways SET status = 'closed', result_json = ?1 WHERE id = ?2")
    .bind(JSON.stringify(drawRecord), options.row.id)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: options.actorId,
    action: options.rerolled ? 'giveaway_rerolled' : 'giveaway_drawn',
    target: String(options.row.id),
    detail: {
      kind: options.row.kind,
      entrantCount: drawRecord.entrantCount,
      winners: drawRecord.winners,
    },
    nowSeconds: () => options.now,
  });

  const winnerSummary =
    options.row.kind === 'giveaway'
      ? winners.length > 0
        ? `Pemenang${options.rerolled ? ' (reroll)' : ''}: ${winners.map((id) => `\`${id}\``).join(', ')} (${entrantIds.length} peserta).`
        : 'Giveaway ditutup tanpa peserta.'
      : `Polling **${options.row.title}** selesai (${entrantIds.length} suara).`;

  await postGiveawayChannelMessage({
    config: options.config,
    env: options.env,
    content: `**${options.row.title}**\n${winnerSummary}`,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  return drawRecord;
}

/** 5-minute scheduler job: closes and cryptographically draws any open giveaway/poll past `ends_at`. */
export async function drawDueGiveaways(options: {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  nowSeconds: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<number> {
  if (!options.config.modules.community) {
    return 0;
  }
  const due = await options.db
    .prepare("SELECT * FROM giveaways WHERE status = 'open' AND ends_at <= ?1 LIMIT 10")
    .bind(options.nowSeconds)
    .all<GiveawayRow>();

  let drawn = 0;
  for (const row of due.results ?? []) {
    await finalizeGiveawayCore({
      db: options.db,
      row,
      actorId: 'scheduler',
      rerolled: false,
      now: options.nowSeconds,
      config: options.config,
      env: options.env,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    drawn += 1;
  }
  return drawn;
}

/** Daily midnight retention purge: removes closed giveaways/polls older than 90 days (`DESIGN.md` §7). */
export async function purgeExpiredGiveaways(db: D1Database, nowSeconds: number): Promise<number> {
  const cutoff = nowSeconds - GIVEAWAY_RETENTION_SECONDS;
  await db
    .prepare(
      "DELETE FROM giveaway_entries WHERE giveaway_id IN (SELECT id FROM giveaways WHERE status = 'closed' AND ends_at < ?1)",
    )
    .bind(cutoff)
    .run();
  const res = await db
    .prepare("DELETE FROM giveaways WHERE status = 'closed' AND ends_at < ?1")
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}

async function enterOrVoteCore(options: {
  db: D1Database;
  giveawayId: number;
  userId: string;
  userRoles: readonly string[];
  choice?: string | undefined;
  now: number;
}): Promise<GiveawayRow> {
  const row = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(options.giveawayId)
    .first<GiveawayRow>();
  if (!row) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Giveaway or poll not found' });
  }
  if (row.status !== 'open' || row.ends_at <= options.now) {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'This item is already closed',
    });
  }
  if (row.required_role_id && !options.userRoles.includes(row.required_role_id)) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Required Discord role missing to participate',
    });
  }

  let validatedChoice: string | null = null;
  if (row.kind === 'poll') {
    const allowedOptions = parseOptionsJson(row.options) ?? [];
    if (!options.choice || !allowedOptions.includes(options.choice)) {
      throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid poll option' });
    }
    validatedChoice = options.choice;
  }

  await options.db
    .prepare(
      `INSERT INTO giveaway_entries (giveaway_id, user_id, choice)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(giveaway_id, user_id) DO UPDATE SET choice = excluded.choice`,
    )
    .bind(row.id, options.userId, validatedChoice)
    .run();

  return row;
}

/** GET /api/giveaways (`TB-021` / `BW-24`). */
export async function handleGetGiveaways(
  options: GiveawaysRouteOptions,
): Promise<{ payload: GiveawaysListResponse; isAuthenticated: boolean }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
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

  const db = options.db;
  const rows = await db
    .prepare('SELECT * FROM giveaways ORDER BY status DESC, ends_at DESC LIMIT ?1')
    .bind(GIVEAWAYS_LIST_LIMIT)
    .all<GiveawayRow>();

  const items = await Promise.all(
    (rows.results ?? []).map((row) => hydrateGiveawayItem(db, row, viewerId)),
  );
  return {
    payload: GiveawaysListResponseSchema.parse({ items }),
    isAuthenticated: viewerId !== null,
  };
}

/** POST /api/giveaways/:id/enter (`TB-021` / `BW-24`): member enters giveaway or votes in poll. */
export async function handleEnterGiveaway(
  options: GiveawaysRouteOptions & { rawId: string },
): Promise<GiveawayMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const giveawayId = parseGiveawayId(options.rawId);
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
    namespace: 'api_giveaway_enter',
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
      detail: { route: 'POST /api/giveaways/:id/enter' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  let choice: string | undefined;
  const contentType = options.request.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('application/json')) {
    const parsed = EnterGiveawayRequestSchema.safeParse(await readBoundedJson(options.request));
    if (!parsed.success) {
      throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid entry payload' });
    }
    choice = parsed.data.choice;
  }

  const row = await enterOrVoteCore({
    db: options.db,
    giveawayId,
    userId: authorized.user.id,
    userRoles: authorized.user.roles,
    choice,
    now,
  });
  const item = await hydrateGiveawayItem(options.db, row, authorized.user.id);
  return GiveawayMutationResponseSchema.parse({ ok: true, item });
}

/** POST /api/staff/giveaways (`TB-021` / `BW-24`): Staff creates a giveaway or poll. */
export async function handleStaffCreateGiveaway(
  options: GiveawaysRouteOptions,
): Promise<GiveawayMutationResponse> {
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
    minimumRole: 'staff',
    requireCsrf: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_staff_giveaway_create',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 10,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/staff/giveaways' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many giveaway creations',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateGiveawayRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid giveaway payload' });
  }

  const safeTitle = sanitizeGiveawayText(parsed.data.title, GIVEAWAY_TITLE_MAX_CHARS);
  if (safeTitle.length < 3) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Title is too short after sanitization',
    });
  }
  let safeOptions: string[] | null = null;
  if (parsed.data.kind === 'poll') {
    const cleaned = (parsed.data.options ?? [])
      .map((o) => sanitizeGiveawayText(o, GIVEAWAY_OPTION_MAX_CHARS))
      .filter((o) => o.length > 0);
    const unique = Array.from(new Set(cleaned));
    if (unique.length !== (parsed.data.options ?? []).length || unique.length < 2) {
      throw new AppError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Poll options must be at least 2 distinct non-empty choices',
      });
    }
    safeOptions = unique;
  }
  const winners = parsed.data.kind === 'giveaway' ? (parsed.data.winners ?? 1) : null;
  const endsAt = now + parsed.data.durationSeconds;

  const insertRes = await options.db
    .prepare(
      `INSERT INTO giveaways (kind, title, options, winners, required_role_id, ends_at, message_id, status, result_json, created_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 'open', NULL, ?7, ?8)`,
    )
    .bind(
      parsed.data.kind,
      safeTitle,
      safeOptions ? JSON.stringify(safeOptions) : null,
      winners,
      parsed.data.requiredRoleId ?? null,
      endsAt,
      authorized.user.id,
      now,
    )
    .run();
  const id = Number(insertRes.meta.last_row_id ?? 1);

  const msgId = await postGiveawayChannelMessage({
    config: options.config,
    env: options.env,
    content:
      parsed.data.kind === 'giveaway'
        ? `**Giveaway: ${safeTitle}**\nPemenang: ${winners} · Klik tombol di bawah untuk ikut!`
        : `**Polling: ${safeTitle}**\nPilih salah satu opsi di bawah!`,
    components: buildGiveawayDiscordComponents(id, parsed.data.kind, safeOptions),
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });
  if (msgId) {
    await options.db
      .prepare('UPDATE giveaways SET message_id = ?1 WHERE id = ?2')
      .bind(msgId, id)
      .run();
  }

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: 'giveaway_created',
    target: String(id),
    detail: { kind: parsed.data.kind, winners, endsAt },
    nowSeconds: () => now,
  });

  const createdRow = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(id)
    .first<GiveawayRow>();
  if (!createdRow) {
    throw new AppError({ status: 500, code: 'INTERNAL', message: 'Failed to load giveaway' });
  }
  const item = await hydrateGiveawayItem(options.db, createdRow, authorized.user.id);
  return GiveawayMutationResponseSchema.parse({ ok: true, item });
}

/** POST /api/staff/giveaways/:id/end (`TB-021` / `BW-24`): Staff ends & draws early. */
export async function handleStaffEndGiveaway(
  options: GiveawaysRouteOptions & { rawId: string },
): Promise<GiveawayMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const giveawayId = parseGiveawayId(options.rawId);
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
    namespace: 'api_staff_giveaway_end',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 10,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/staff/giveaways/:id/end' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const row = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(giveawayId)
    .first<GiveawayRow>();
  if (!row) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Giveaway or poll not found' });
  }
  if (row.status === 'closed') {
    throw new AppError({ status: 409, code: 'BAD_REQUEST', message: 'Already closed' });
  }

  await finalizeGiveawayCore({
    db: options.db,
    row,
    actorId: authorized.user.id,
    rerolled: false,
    now,
    config: options.config,
    env: options.env,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const updatedRow = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(giveawayId)
    .first<GiveawayRow>();
  if (!updatedRow) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Giveaway or poll not found' });
  }
  const item = await hydrateGiveawayItem(options.db, updatedRow, authorized.user.id);
  return GiveawayMutationResponseSchema.parse({ ok: true, item });
}

/** POST /api/owner/giveaways/:id/reroll (`TB-021` / `BW-24`): Owner rerolls an ended giveaway. */
export async function handleOwnerRerollGiveaway(
  options: GiveawaysRouteOptions & { rawId: string },
): Promise<GiveawayMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const giveawayId = parseGiveawayId(options.rawId);
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const authorized = await requireAuthorizedUser({
    request: options.request,
    config: options.config,
    env: options.env,
    db: options.db,
    environment: options.environment,
    appVersion: options.appVersion,
    minimumRole: 'owner',
    requireCsrf: true,
    requireFreshLogin: true,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_owner_giveaway_reroll',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 10,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/owner/giveaways/:id/reroll' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many reroll requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const row = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(giveawayId)
    .first<GiveawayRow>();
  if (!row || row.kind !== 'giveaway') {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Giveaway not found' });
  }
  if (row.status !== 'closed') {
    throw new AppError({ status: 409, code: 'BAD_REQUEST', message: 'Giveaway has not ended yet' });
  }

  await finalizeGiveawayCore({
    db: options.db,
    row,
    actorId: authorized.user.id,
    rerolled: true,
    now,
    config: options.config,
    env: options.env,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
  });

  const updatedRow = await options.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(giveawayId)
    .first<GiveawayRow>();
  if (!updatedRow) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Giveaway or poll not found' });
  }
  const item = await hydrateGiveawayItem(options.db, updatedRow, authorized.user.id);
  return GiveawayMutationResponseSchema.parse({ ok: true, item });
}

/** Discord `giveaway:enter:<id>` interaction button handler (`POST /discord/interactions`). */
export async function handleGiveawayButtonInteraction(
  payload: DiscordInteractionPayload,
  ctx: { config: HubConfig; db: D1Database | undefined; now: number },
): Promise<DiscordInteractionResponse> {
  if (!ctx.config.modules.community || !ctx.db) {
    return buildInteractionMessageResponse('Fitur giveaway belum aktif.', { ephemeral: true });
  }
  if (payload.member?.user?.bot || payload.user?.bot) {
    return buildInteractionMessageResponse('Bot tidak dapat mengikuti giveaway.', {
      ephemeral: true,
    });
  }
  const actorId = getInteractionActorId(payload);
  const [, action, rawId] = (payload.data?.custom_id ?? '').split(':');
  const giveawayId = Number(rawId);
  if (!actorId || action !== 'enter' || !Number.isInteger(giveawayId) || giveawayId < 1) {
    return buildInteractionMessageResponse('Tombol giveaway tidak valid.', { ephemeral: true });
  }

  try {
    const row = await enterOrVoteCore({
      db: ctx.db,
      giveawayId,
      userId: actorId,
      userRoles: payload.member?.roles ?? [],
      now: ctx.now,
    });
    return buildInteractionMessageResponse(
      `Kamu berhasil terdaftar di giveaway **${row.title}**!`,
      { ephemeral: true },
    );
  } catch (err) {
    const msg = err instanceof AppError ? err.message : 'Gagal mendaftar giveaway.';
    return buildInteractionMessageResponse(msg, { ephemeral: true });
  }
}

/** Discord `poll:vote:<id>:<idx>` interaction button handler (`POST /discord/interactions`). */
export async function handlePollButtonInteraction(
  payload: DiscordInteractionPayload,
  ctx: { config: HubConfig; db: D1Database | undefined; now: number },
): Promise<DiscordInteractionResponse> {
  if (!ctx.config.modules.community || !ctx.db) {
    return buildInteractionMessageResponse('Fitur polling belum aktif.', { ephemeral: true });
  }
  if (payload.member?.user?.bot || payload.user?.bot) {
    return buildInteractionMessageResponse('Bot tidak dapat memilih di polling.', {
      ephemeral: true,
    });
  }
  const actorId = getInteractionActorId(payload);
  const [, action, rawId, rawIdx] = (payload.data?.custom_id ?? '').split(':');
  const giveawayId = Number(rawId);
  const idx = Number(rawIdx);
  if (!actorId || action !== 'vote' || !Number.isInteger(giveawayId) || !Number.isInteger(idx)) {
    return buildInteractionMessageResponse('Tombol polling tidak valid.', { ephemeral: true });
  }

  const row = await ctx.db
    .prepare('SELECT * FROM giveaways WHERE id = ?1')
    .bind(giveawayId)
    .first<GiveawayRow>();
  const opts = parseOptionsJson(row?.options ?? null) ?? [];
  const chosen = opts[idx];
  if (!row || !chosen) {
    return buildInteractionMessageResponse('Opsi polling tidak ditemukan.', { ephemeral: true });
  }

  try {
    await enterOrVoteCore({
      db: ctx.db,
      giveawayId,
      userId: actorId,
      userRoles: payload.member?.roles ?? [],
      choice: chosen,
      now: ctx.now,
    });
    return buildInteractionMessageResponse(`Suaramu tercatat untuk: **${chosen}**.`, {
      ephemeral: true,
    });
  } catch (err) {
    const msg = err instanceof AppError ? err.message : 'Gagal mencatat pilihan.';
    return buildInteractionMessageResponse(msg, { ephemeral: true });
  }
}
