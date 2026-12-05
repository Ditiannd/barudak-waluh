import {
  CreateLfgPostRequestSchema,
  LFG_AUTO_CLOSE_AFTER_START_SECONDS,
  LFG_CREATE_COOLDOWN_SECONDS,
  LFG_GAME_MAX_CHARS,
  LFG_MAX_AHEAD_SECONDS,
  LFG_MAX_OPEN_PER_MEMBER,
  LFG_NOTE_MAX_CHARS,
  LFG_RETENTION_SECONDS,
  LfgListResponseSchema,
  LfgMutationResponseSchema,
  LfgPostItemSchema,
  MAX_FORM_BODY_BYTES,
  buildInteractionMessageResponse,
  buildLfgDiscordComponents,
  getInteractionActorId,
  validateLfgText,
  z,
  type DiscordInteractionPayload,
  type DiscordInteractionResponse,
  type HubConfig,
  type LfgListResponse,
  type LfgMutationResponse,
  type LfgPostItem,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { resolveAuthenticatedSession } from '../auth/sessions';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { isReadOnlyMode } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const LFG_LIST_LIMIT = 30;
const LFG_JOIN_LIMIT_PER_MIN = 20;

const DiscordForumThreadResponseSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
});

export interface LfgRouteOptions {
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

interface LfgRow {
  id: number;
  author_id: string;
  game: string;
  note: string | null;
  starts_at: number;
  slots: number;
  thread_id: string | null;
  status: string;
  created_at: number;
  joined_count: number;
  joined_by_me: number;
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

function parsePostId(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid Mabar post ID' });
  }
  return parsed;
}

function mapLfgRow(row: LfgRow): LfgPostItem {
  return LfgPostItemSchema.parse({
    id: row.id,
    authorId: row.author_id,
    game: row.game,
    note: row.note ?? null,
    startsAt: row.starts_at,
    slots: row.slots,
    joinedCount: Number(row.joined_count ?? 0),
    joinedByMe: Number(row.joined_by_me ?? 0) > 0,
    threadId: row.thread_id ?? null,
    status: row.status === 'open' ? 'open' : 'closed',
    createdAt: row.created_at,
  });
}

/** Closes any open Mabar posts whose start time is >= 2 hours in the past (BW-20). */
export async function expireStaleLfgPosts(db: D1Database, nowSeconds: number): Promise<void> {
  const cutoff = nowSeconds - LFG_AUTO_CLOSE_AFTER_START_SECONDS;
  await db
    .prepare("UPDATE lfg_posts SET status = 'closed' WHERE status = 'open' AND starts_at <= ?1")
    .bind(cutoff)
    .run();
}

/** Purges closed Mabar posts older than 90 days (docs/DESIGN.md §7). */
export async function purgeExpiredLfgPosts(db: D1Database, nowSeconds: number): Promise<number> {
  const cutoff = nowSeconds - LFG_RETENTION_SECONDS;
  await db
    .prepare(
      `DELETE FROM lfg_joins
       WHERE post_id IN (SELECT id FROM lfg_posts WHERE status = 'closed' AND created_at < ?1)`,
    )
    .bind(cutoff)
    .run();
  const res = await db
    .prepare("DELETE FROM lfg_posts WHERE status = 'closed' AND created_at < ?1")
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}

async function fetchLfgPostById(
  db: D1Database,
  postId: number,
  viewerId: string | null,
): Promise<LfgPostItem | null> {
  const row = await db
    .prepare(
      `SELECT p.id, p.author_id, p.game, p.note, p.starts_at, p.slots, p.thread_id, p.status, p.created_at,
              (SELECT COUNT(*) FROM lfg_joins j WHERE j.post_id = p.id) AS joined_count,
              CASE WHEN ?2 IS NOT NULL AND EXISTS (
                SELECT 1 FROM lfg_joins j2 WHERE j2.post_id = p.id AND j2.user_id = ?2
              ) THEN 1 ELSE 0 END AS joined_by_me
       FROM lfg_posts p
       WHERE p.id = ?1`,
    )
    .bind(postId, viewerId)
    .first<LfgRow>();
  return row ? mapLfgRow(row) : null;
}

async function joinLfgPostCore(
  db: D1Database,
  postId: number,
  userId: string,
  now: number,
): Promise<LfgPostItem> {
  await expireStaleLfgPosts(db, now);
  const existing = await fetchLfgPostById(db, postId, userId);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Mabar post not found' });
  }
  if (existing.status !== 'open') {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'Mabar post is already closed',
    });
  }
  if (!existing.joinedByMe && existing.joinedCount >= existing.slots) {
    await db.prepare("UPDATE lfg_posts SET status = 'closed' WHERE id = ?1").bind(postId).run();
    throw new AppError({ status: 409, code: 'BAD_REQUEST', message: 'Mabar post is full' });
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO lfg_joins (post_id, user_id, created_at)
       VALUES (?1, ?2, ?3)`,
    )
    .bind(postId, userId, now)
    .run();

  const updated = await fetchLfgPostById(db, postId, userId);
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Mabar post not found' });
  }
  if (updated.status === 'open' && updated.joinedCount >= updated.slots) {
    await db.prepare("UPDATE lfg_posts SET status = 'closed' WHERE id = ?1").bind(postId).run();
    return { ...updated, status: 'closed' };
  }
  return updated;
}

async function leaveLfgPostCore(
  db: D1Database,
  postId: number,
  userId: string,
  now: number,
): Promise<LfgPostItem> {
  await expireStaleLfgPosts(db, now);
  const existing = await fetchLfgPostById(db, postId, userId);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Mabar post not found' });
  }
  if (existing.authorId === userId) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Author cannot leave their own post; cancel it instead',
    });
  }
  await db
    .prepare('DELETE FROM lfg_joins WHERE post_id = ?1 AND user_id = ?2')
    .bind(postId, userId)
    .run();

  const updated = await fetchLfgPostById(db, postId, userId);
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Mabar post not found' });
  }
  return updated;
}

/**
 * GET /api/lfg (`TB-018` / `BW-20`):
 * Lists open Mabar posts (auto-closing posts >= 2 h past start).
 */
export async function handleGetLfgPosts(
  options: LfgRouteOptions,
): Promise<{ payload: LfgListResponse; isAuthenticated: boolean }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  await expireStaleLfgPosts(options.db, now);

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

  const rows = await options.db
    .prepare(
      `SELECT p.id, p.author_id, p.game, p.note, p.starts_at, p.slots, p.thread_id, p.status, p.created_at,
              (SELECT COUNT(*) FROM lfg_joins j WHERE j.post_id = p.id) AS joined_count,
              CASE WHEN ?1 IS NOT NULL AND EXISTS (
                SELECT 1 FROM lfg_joins j2 WHERE j2.post_id = p.id AND j2.user_id = ?1
              ) THEN 1 ELSE 0 END AS joined_by_me
       FROM lfg_posts p
       WHERE p.status = 'open'
       ORDER BY p.starts_at ASC, p.id DESC
       LIMIT ?2`,
    )
    .bind(viewerId, LFG_LIST_LIMIT)
    .all<LfgRow>();

  return {
    payload: LfgListResponseSchema.parse({
      posts: (rows.results ?? []).map(mapLfgRow),
    }),
    isAuthenticated: viewerId !== null,
  };
}

/**
 * POST /api/lfg (`TB-018` / `BW-20`):
 * Creates a Mabar post (1 per 5 min, max 3 open per member), auto-joins the author,
 * and opens a forum thread with Join/Leave interaction buttons when `channels.lfg` is configured.
 */
export async function handleCreateLfgPost(options: LfgRouteOptions): Promise<LfgMutationResponse> {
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
    namespace: 'api_lfg_create',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 1,
    windowSeconds: LFG_CREATE_COOLDOWN_SECONDS,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/lfg' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Wait 5 minutes before creating another Mabar post',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateLfgPostRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid Mabar post payload',
    });
  }

  const gameCheck = validateLfgText(parsed.data.game, LFG_GAME_MAX_CHARS);
  if (!gameCheck.ok) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: `Invalid game title (${gameCheck.reason})`,
    });
  }
  const noteCheck = validateLfgText(parsed.data.note ?? '', LFG_NOTE_MAX_CHARS, {
    allowEmpty: true,
  });
  if (!noteCheck.ok) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: `Invalid note (${noteCheck.reason})`,
    });
  }

  if (parsed.data.startsAt < now - 60 || parsed.data.startsAt > now + LFG_MAX_AHEAD_SECONDS) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Start time must be between now and 24 hours ahead',
    });
  }

  await expireStaleLfgPosts(options.db, now);
  const openCountRow = await options.db
    .prepare("SELECT COUNT(*) AS n FROM lfg_posts WHERE author_id = ?1 AND status = 'open'")
    .bind(authorized.user.id)
    .first<{ n: number }>();
  if (Number(openCountRow?.n ?? 0) >= LFG_MAX_OPEN_PER_MEMBER) {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'Maximum 3 open Mabar posts per member reached',
    });
  }

  const insertRes = await options.db
    .prepare(
      `INSERT INTO lfg_posts (author_id, game, note, starts_at, slots, thread_id, status, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, 'open', ?6)`,
    )
    .bind(
      authorized.user.id,
      gameCheck.value,
      noteCheck.value.length > 0 ? noteCheck.value : null,
      parsed.data.startsAt,
      parsed.data.slots,
      now,
    )
    .run();
  const postId = Number(insertRes.meta.last_row_id ?? 1);

  await options.db
    .prepare('INSERT INTO lfg_joins (post_id, user_id, created_at) VALUES (?1, ?2, ?3)')
    .bind(postId, authorized.user.id, now)
    .run();

  const lfgChannelId = options.config.channels.lfg;
  const botToken = getBotToken(options.env);
  if (SNOWFLAKE_RE.test(lfgChannelId) && botToken) {
    try {
      const startIso = new Date(parsed.data.startsAt * 1000).toISOString().slice(0, 16);
      const threadRes = await discordFetch({
        path: `/channels/${lfgChannelId}/threads`,
        method: 'POST',
        auth: 'bot',
        botToken,
        body: {
          name: `${gameCheck.value} (${parsed.data.slots} slot)`.slice(0, 100),
          message: {
            content: [
              `**Mabar: ${gameCheck.value}**`,
              noteCheck.value ? `Catatan: ${noteCheck.value}` : null,
              `Mulai: ${startIso} UTC · Slot: 1/${parsed.data.slots}`,
            ]
              .filter(Boolean)
              .join('\n'),
            allowed_mentions: { parse: [] },
            components: buildLfgDiscordComponents(postId),
          },
        },
        includeAllowedMentions: false,
        schema: DiscordForumThreadResponseSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      await options.db
        .prepare('UPDATE lfg_posts SET thread_id = ?1 WHERE id = ?2')
        .bind(threadRes.data.id, postId)
        .run();
    } catch (err) {
      if (!(err instanceof DiscordApiError)) {
        throw err;
      }
    }
  }

  const created = await fetchLfgPostById(options.db, postId, authorized.user.id);
  if (!created) {
    throw new AppError({
      status: 500,
      code: 'INTERNAL',
      message: 'Failed to load Mabar post',
    });
  }
  return LfgMutationResponseSchema.parse({ ok: true, post: created });
}

/** POST /api/lfg/:id/join (`TB-018` / `BW-20`). */
export async function handleJoinLfgPost(
  options: LfgRouteOptions & { rawPostId: string },
): Promise<LfgMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const postId = parsePostId(options.rawPostId);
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
    namespace: 'api_lfg_join',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: LFG_JOIN_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/lfg/:id/join' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const post = await joinLfgPostCore(options.db, postId, authorized.user.id, now);
  return LfgMutationResponseSchema.parse({ ok: true, post });
}

/** DELETE /api/lfg/:id/join (`TB-018` / `BW-20`). */
export async function handleLeaveLfgPost(
  options: LfgRouteOptions & { rawPostId: string },
): Promise<LfgMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const postId = parsePostId(options.rawPostId);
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
    namespace: 'api_lfg_leave',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: LFG_JOIN_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'DELETE /api/lfg/:id/join' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const post = await leaveLfgPostCore(options.db, postId, authorized.user.id, now);
  return LfgMutationResponseSchema.parse({ ok: true, post });
}

/** DELETE /api/lfg/:id (`TB-018` / `BW-20`): author cancels or staff/owner removes a Mabar post. */
export async function handleCloseLfgPost(
  options: LfgRouteOptions & { rawPostId: string },
): Promise<LfgMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const postId = parsePostId(options.rawPostId);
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
    namespace: 'api_lfg_close',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: LFG_JOIN_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'DELETE /api/lfg/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await fetchLfgPostById(options.db, postId, authorized.user.id);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Mabar post not found' });
  }
  const isStaff = authorized.user.role === 'staff' || authorized.user.role === 'owner';
  if (existing.authorId !== authorized.user.id && !isStaff) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only the post author or staff can close this Mabar post',
    });
  }

  await options.db
    .prepare("UPDATE lfg_posts SET status = 'closed' WHERE id = ?1")
    .bind(postId)
    .run();

  if (isStaff && existing.authorId !== authorized.user.id) {
    await recordAuditLog({
      db: options.db,
      actorId: authorized.user.id,
      action: 'lfg_post_removed',
      target: String(postId),
      detail: { authorId: existing.authorId, game: existing.game },
      nowSeconds: () => now,
    });
  }

  return LfgMutationResponseSchema.parse({
    ok: true,
    post: { ...existing, status: 'closed' },
  });
}

/** Discord `/mabar` slash command handler wired into `POST /discord/interactions`. */
export async function handleMabarSlashCommand(
  _payload: DiscordInteractionPayload,
  ctx: { config: HubConfig; db: D1Database | undefined; now: number },
): Promise<DiscordInteractionResponse> {
  if (!ctx.config.modules.community || !ctx.db) {
    return buildInteractionMessageResponse('Fitur Mabar belum aktif di server ini.', {
      ephemeral: true,
    });
  }
  if (!(await isReadOnlyMode(ctx.db))) {
    await expireStaleLfgPosts(ctx.db, ctx.now);
  }
  const rows = await ctx.db
    .prepare(
      `SELECT p.id, p.game, p.slots,
              (SELECT COUNT(*) FROM lfg_joins j WHERE j.post_id = p.id) AS joined_count
       FROM lfg_posts p
       WHERE p.status = 'open'
       ORDER BY p.starts_at ASC
       LIMIT 5`,
    )
    .all<{ id: number; game: string; slots: number; joined_count: number }>();

  const baseUrl = ctx.config.site.url.replace(/\/+$/, '');
  if ((rows.results ?? []).length === 0) {
    return buildInteractionMessageResponse(
      `Belum ada ajakan mabar yang terbuka. Buat baru di ${baseUrl}/dashboard`,
      { ephemeral: true },
    );
  }
  const lines = (rows.results ?? []).map(
    (r) => `- **${r.game}** (${r.joined_count}/${r.slots} slot)`,
  );
  return buildInteractionMessageResponse(
    `Mabar yang sedang terbuka:\n${lines.join('\n')}\nLihat & gabung di ${baseUrl}/dashboard`,
    { ephemeral: true },
  );
}

/** Discord `mabar:join:<id>` and `mabar:leave:<id>` button handler wired into `POST /discord/interactions`. */
export async function handleMabarButtonInteraction(
  payload: DiscordInteractionPayload,
  ctx: { config: HubConfig; db: D1Database | undefined; now: number },
): Promise<DiscordInteractionResponse> {
  if (!ctx.config.modules.community || !ctx.db) {
    return buildInteractionMessageResponse('Fitur Mabar belum aktif.', { ephemeral: true });
  }
  if (payload.member?.user?.bot || payload.user?.bot) {
    return buildInteractionMessageResponse('Bot tidak dapat bergabung ke mabar.', {
      ephemeral: true,
    });
  }
  const actorId = getInteractionActorId(payload);
  const customId = payload.data?.custom_id ?? '';
  const [, action, rawId] = customId.split(':');
  const postId = Number(rawId);

  if (
    !actorId ||
    (action !== 'join' && action !== 'leave') ||
    !Number.isInteger(postId) ||
    postId < 1
  ) {
    return buildInteractionMessageResponse('Tombol mabar tidak valid.', { ephemeral: true });
  }

  try {
    if (action === 'join') {
      const post = await joinLfgPostCore(ctx.db, postId, actorId, ctx.now);
      const statusText = post.status === 'closed' ? ' (Slot penuh!)' : '';
      return buildInteractionMessageResponse(
        `Kamu bergabung ke mabar **${post.game}** (${post.joinedCount}/${post.slots} slot)${statusText}`,
        { ephemeral: true },
      );
    }
    const post = await leaveLfgPostCore(ctx.db, postId, actorId, ctx.now);
    return buildInteractionMessageResponse(
      `Kamu keluar dari mabar **${post.game}** (${post.joinedCount}/${post.slots} slot).`,
      { ephemeral: true },
    );
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'Gagal memperbarui status mabar.';
    return buildInteractionMessageResponse(message, { ephemeral: true });
  }
}
