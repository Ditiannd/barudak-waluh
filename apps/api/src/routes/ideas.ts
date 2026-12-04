import {
  CreateIdeaRequestSchema,
  IDEA_BODY_MAX_CHARS,
  IDEA_TITLE_MAX_CHARS,
  IdeaItemSchema,
  IdeaMutationResponseSchema,
  IdeaStatusSchema,
  IdeasListResponseSchema,
  MAX_FORM_BODY_BYTES,
  StaffUpdateIdeaRequestSchema,
  sanitizeIdeaText,
  z,
  type HubConfig,
  type IdeaItem,
  type IdeaMutationResponse,
  type IdeasListResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { resolveAuthenticatedSession } from '../auth/sessions';
import { DiscordApiError, discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const IDEAS_LIST_LIMIT = 50;
const IDEAS_CREATE_LIMIT_PER_HOUR = 5;
const IDEAS_VOTE_LIMIT_PER_MIN = 30;
const IDEAS_STAFF_LIMIT_PER_MIN = 30;

const DiscordForumThreadSchema = z.object({
  id: z.string().regex(SNOWFLAKE_RE),
});
const AnyDiscordSuccessSchema = z.unknown();

export interface IdeasRouteOptions {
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

interface IdeaRow {
  id: number;
  author_id: string;
  title: string;
  body: string;
  status: string;
  thread_id: string | null;
  merged_into_id: number | null;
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

function parseIdeaId(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid idea ID' });
  }
  return parsed;
}

function mapIdeaRow(row: IdeaRow): IdeaItem {
  const statusParsed = IdeaStatusSchema.safeParse(row.status);
  return IdeaItemSchema.parse({
    id: row.id,
    authorId: row.author_id,
    title: row.title,
    body: row.body,
    status: statusParsed.success ? statusParsed.data : 'new',
    threadId: row.thread_id ?? null,
    mergedIntoId: row.merged_into_id ?? null,
    voteCount: Number(row.vote_count ?? 0),
    votedByMe: Number(row.voted_by_me ?? 0) > 0,
    createdAt: row.created_at,
  });
}

async function fetchIdeaById(
  db: D1Database,
  ideaId: number,
  viewerId: string | null,
): Promise<IdeaItem | null> {
  const row = await db
    .prepare(
      `SELECT i.id, i.author_id, i.title, i.body, i.status, i.thread_id, i.merged_into_id, i.created_at,
              (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS vote_count,
              CASE WHEN ?2 IS NOT NULL AND EXISTS (
                SELECT 1 FROM idea_votes v2 WHERE v2.idea_id = i.id AND v2.user_id = ?2
              ) THEN 1 ELSE 0 END AS voted_by_me
       FROM ideas i
       WHERE i.id = ?1`,
    )
    .bind(ideaId, viewerId)
    .first<IdeaRow>();
  return row ? mapIdeaRow(row) : null;
}

/**
 * GET /api/ideas (`TB-019` / `BW-22`):
 * Lists suggestions sorted by vote count desc + newest, with optional `?status=` filter.
 */
export async function handleGetIdeas(
  options: IdeasRouteOptions,
): Promise<{ payload: IdeasListResponse; isAuthenticated: boolean }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);

  const url = new URL(options.request.url);
  const rawStatus = url.searchParams.get('status');
  const statusParsed = rawStatus ? IdeaStatusSchema.safeParse(rawStatus) : null;
  if (statusParsed && !statusParsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid status filter' });
  }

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

  const rows = statusParsed?.success
    ? await options.db
        .prepare(
          `SELECT i.id, i.author_id, i.title, i.body, i.status, i.thread_id, i.merged_into_id, i.created_at,
                  (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS vote_count,
                  CASE WHEN ?1 IS NOT NULL AND EXISTS (
                    SELECT 1 FROM idea_votes v2 WHERE v2.idea_id = i.id AND v2.user_id = ?1
                  ) THEN 1 ELSE 0 END AS voted_by_me
           FROM ideas i
           WHERE i.status = ?2
           ORDER BY vote_count DESC, i.created_at DESC
           LIMIT ?3`,
        )
        .bind(viewerId, statusParsed.data, IDEAS_LIST_LIMIT)
        .all<IdeaRow>()
    : await options.db
        .prepare(
          `SELECT i.id, i.author_id, i.title, i.body, i.status, i.thread_id, i.merged_into_id, i.created_at,
                  (SELECT COUNT(*) FROM idea_votes v WHERE v.idea_id = i.id) AS vote_count,
                  CASE WHEN ?1 IS NOT NULL AND EXISTS (
                    SELECT 1 FROM idea_votes v2 WHERE v2.idea_id = i.id AND v2.user_id = ?1
                  ) THEN 1 ELSE 0 END AS voted_by_me
           FROM ideas i
           ORDER BY vote_count DESC, i.created_at DESC
           LIMIT ?2`,
        )
        .bind(viewerId, IDEAS_LIST_LIMIT)
        .all<IdeaRow>();

  return {
    payload: IdeasListResponseSchema.parse({
      ideas: (rows.results ?? []).map(mapIdeaRow),
    }),
    isAuthenticated: viewerId !== null,
  };
}

/**
 * POST /api/ideas (`TB-019` / `BW-22`):
 * Submits a new suggestion (title <= 80, body <= 500), auto-upvotes for author,
 * and mirrors to a Discord forum thread in `channels.ideas` with `allowed_mentions` none.
 */
export async function handleCreateIdea(options: IdeasRouteOptions): Promise<IdeaMutationResponse> {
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
    namespace: 'api_ideas_create',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: IDEAS_CREATE_LIMIT_PER_HOUR,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/ideas' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many suggestions submitted. Please try again later.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateIdeaRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid suggestion payload',
    });
  }

  const safeTitle = sanitizeIdeaText(parsed.data.title, IDEA_TITLE_MAX_CHARS);
  const safeBody = sanitizeIdeaText(parsed.data.body, IDEA_BODY_MAX_CHARS);
  if (safeTitle.length < 3 || safeBody.length < 10) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Suggestion title or details are too short after normalization',
    });
  }

  const insertRes = await options.db
    .prepare(
      `INSERT INTO ideas (author_id, title, body, status, thread_id, merged_into_id, created_at)
       VALUES (?1, ?2, ?3, 'new', NULL, NULL, ?4)`,
    )
    .bind(authorized.user.id, safeTitle, safeBody, now)
    .run();
  const ideaId = Number(insertRes.meta.last_row_id ?? 1);

  await options.db
    .prepare('INSERT OR IGNORE INTO idea_votes (idea_id, user_id) VALUES (?1, ?2)')
    .bind(ideaId, authorized.user.id)
    .run();

  const ideasChannelId = options.config.channels.ideas;
  const botToken = getBotToken(options.env);
  if (SNOWFLAKE_RE.test(ideasChannelId) && botToken) {
    try {
      const threadRes = await discordFetch({
        path: `/channels/${ideasChannelId}/threads`,
        method: 'POST',
        auth: 'bot',
        botToken,
        body: {
          name: safeTitle.slice(0, 100),
          message: {
            content: `**Saran #${ideaId}: ${safeTitle}**\n${safeBody}`,
            allowed_mentions: { parse: [] },
          },
        },
        includeAllowedMentions: false,
        schema: DiscordForumThreadSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      await options.db
        .prepare('UPDATE ideas SET thread_id = ?1 WHERE id = ?2')
        .bind(threadRes.data.id, ideaId)
        .run();
    } catch (err) {
      if (!(err instanceof DiscordApiError)) {
        throw err;
      }
    }
  }

  const created = await fetchIdeaById(options.db, ideaId, authorized.user.id);
  if (!created) {
    throw new AppError({ status: 500, code: 'INTERNAL', message: 'Failed to load suggestion' });
  }
  return IdeaMutationResponseSchema.parse({ ok: true, idea: created });
}

/**
 * POST /api/ideas/:id/vote (`TB-019` / `BW-22`):
 * Toggles one upvote per authenticated member per suggestion.
 */
export async function handleVoteIdea(
  options: IdeasRouteOptions & { rawIdeaId: string },
): Promise<IdeaMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const ideaId = parseIdeaId(options.rawIdeaId);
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
    namespace: 'api_ideas_vote',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: IDEAS_VOTE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/ideas/:id/vote' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many vote requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await fetchIdeaById(options.db, ideaId, authorized.user.id);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Suggestion not found' });
  }

  if (existing.votedByMe) {
    await options.db
      .prepare('DELETE FROM idea_votes WHERE idea_id = ?1 AND user_id = ?2')
      .bind(ideaId, authorized.user.id)
      .run();
  } else {
    await options.db
      .prepare('INSERT OR IGNORE INTO idea_votes (idea_id, user_id) VALUES (?1, ?2)')
      .bind(ideaId, authorized.user.id)
      .run();
  }

  const updated = await fetchIdeaById(options.db, ideaId, authorized.user.id);
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Suggestion not found' });
  }
  return IdeaMutationResponseSchema.parse({ ok: true, idea: updated });
}

/**
 * PATCH /api/staff/ideas/:id (`TB-019` / `BW-22`):
 * Staff/Owner sets suggestion status (`new`/`planned`/`doing`/`done`/`declined`) or merges
 * duplicates (`mergeIntoId`), posting a status update to the mirrored Discord forum thread
 * and logging to `audit_log`.
 */
export async function handleStaffPatchIdea(
  options: IdeasRouteOptions & { rawIdeaId: string },
): Promise<IdeaMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const ideaId = parseIdeaId(options.rawIdeaId);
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
    namespace: 'api_staff_ideas_patch',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: IDEAS_STAFF_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'PATCH /api/staff/ideas/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many staff idea updates',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = StaffUpdateIdeaRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid suggestion update payload',
    });
  }

  const existing = await fetchIdeaById(options.db, ideaId, authorized.user.id);
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Suggestion not found' });
  }

  let nextStatus = parsed.data.status ?? existing.status;
  let nextMergedIntoId = existing.mergedIntoId;

  if (parsed.data.mergeIntoId !== undefined) {
    if (parsed.data.mergeIntoId === ideaId) {
      throw new AppError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Cannot merge a suggestion into itself',
      });
    }
    const target = await fetchIdeaById(options.db, parsed.data.mergeIntoId, authorized.user.id);
    if (!target) {
      throw new AppError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Merge target suggestion not found',
      });
    }
    await options.db
      .prepare(
        `INSERT OR IGNORE INTO idea_votes (idea_id, user_id)
         SELECT ?1, user_id FROM idea_votes WHERE idea_id = ?2`,
      )
      .bind(parsed.data.mergeIntoId, ideaId)
      .run();
    nextStatus = 'declined';
    nextMergedIntoId = parsed.data.mergeIntoId;
  }

  await options.db
    .prepare('UPDATE ideas SET status = ?1, merged_into_id = ?2 WHERE id = ?3')
    .bind(nextStatus, nextMergedIntoId, ideaId)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: parsed.data.mergeIntoId ? 'idea_merged' : 'idea_status_updated',
    target: String(ideaId),
    detail: {
      previousStatus: existing.status,
      nextStatus,
      mergedIntoId: nextMergedIntoId,
    },
    nowSeconds: () => now,
  });

  const botToken = getBotToken(options.env);
  if (existing.threadId && botToken) {
    const updateText = nextMergedIntoId
      ? `Status diperbarui: **${nextStatus}** (digabung ke saran #${nextMergedIntoId}).`
      : `Status saran diperbarui menjadi: **${nextStatus}**.`;
    try {
      await discordFetch({
        path: `/channels/${existing.threadId}/messages`,
        method: 'POST',
        auth: 'bot',
        botToken,
        body: { content: updateText, allowed_mentions: { parse: [] } },
        includeAllowedMentions: true,
        schema: AnyDiscordSuccessSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
    } catch (err) {
      if (!(err instanceof DiscordApiError)) {
        throw err;
      }
    }
  }

  const updated = await fetchIdeaById(options.db, ideaId, authorized.user.id);
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Suggestion not found' });
  }
  return IdeaMutationResponseSchema.parse({ ok: true, idea: updated });
}
