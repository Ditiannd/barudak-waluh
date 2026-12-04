import {
  CreateAppealRequestSchema,
  CreateReportRequestSchema,
  MAX_FORM_BODY_BYTES,
  MyReportItemSchema,
  MyReportsResponseSchema,
  QueueKindSchema,
  QueueStatusSchema,
  StaffQueueItemSchema,
  StaffQueueListResponseSchema,
  UpdateQueueItemRequestSchema,
  type HubConfig,
  type MyReportItem,
  type MyReportsResponse,
  type StaffQueueItem,
  type StaffQueueListResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import {
  assertSameOriginAndCsrf,
  resolveAuthenticatedSession,
  type SessionRecord,
} from '../auth/sessions';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';

const textEncoder = new TextEncoder();
const MEMBER_SUBMIT_LIMIT_PER_HOUR = 5;
const MEMBER_READ_LIMIT_PER_MIN = 60;
const STAFF_QUEUE_LIMIT = 50;

export interface QueueRouteOptions {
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

interface QueueRow {
  id: number;
  kind: string;
  reporter_id: string;
  target_id: string | null;
  status: string;
  assignee_id: string | null;
  body: string;
  public_note: string | null;
  created_at: number;
  updated_at: number;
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

async function requireMemberSession(
  options: QueueRouteOptions,
  now: number,
  requireCsrf: boolean,
): Promise<{ db: D1Database; pepper: string; session: SessionRecord }> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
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

function toMyReportItem(row: QueueRow): MyReportItem {
  return MyReportItemSchema.parse({
    id: row.id,
    kind: row.kind,
    status: row.status,
    publicNote: row.public_note ?? null,
    createdAt: new Date(row.created_at * 1000).toISOString(),
    updatedAt: new Date(row.updated_at * 1000).toISOString(),
  });
}

function toStaffQueueItem(row: QueueRow): StaffQueueItem {
  return StaffQueueItemSchema.parse({
    id: row.id,
    kind: row.kind,
    reporterId: row.reporter_id,
    targetId: row.target_id ?? null,
    status: row.status,
    assigneeId: row.assignee_id ?? null,
    body: row.body,
    publicNote: row.public_note ?? null,
    createdAt: new Date(row.created_at * 1000).toISOString(),
    updatedAt: new Date(row.updated_at * 1000).toISOString(),
  });
}

/**
 * POST /api/appeals (`T-029` / `H5`):
 * Submits a ban appeal; strictly enforces at most one open appeal (`status != 'done'`) per user.
 */
export async function handleCreateAppeal(options: QueueRouteOptions): Promise<MyReportItem> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireMemberSession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_appeals_create',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: MEMBER_SUBMIT_LIMIT_PER_HOUR,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: session.userId,
      detail: { route: 'POST /api/appeals' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many appeal submissions. Please try again later.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateAppealRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid appeal payload',
    });
  }

  const existingOpen = await db
    .prepare(
      "SELECT id FROM queue_items WHERE kind = 'appeal' AND reporter_id = ?1 AND status != 'done' LIMIT 1",
    )
    .bind(session.userId)
    .first<{ id: number }>();
  if (existingOpen) {
    throw new AppError({
      status: 409,
      code: 'BAD_REQUEST',
      message: 'You already have an open appeal',
    });
  }

  const insertQueue = await db
    .prepare(
      `INSERT INTO queue_items (kind, reporter_id, target_id, status, assignee_id, body, public_note, created_at, updated_at)
       VALUES ('appeal', ?1, NULL, 'new', NULL, ?2, NULL, ?3, ?3)`,
    )
    .bind(session.userId, parsed.data.body, now)
    .run();
  const id = Number(insertQueue.meta.last_row_id ?? 1);

  await db
    .prepare("INSERT INTO appeals (user_id, body, status, created_at) VALUES (?1, ?2, 'open', ?3)")
    .bind(session.userId, parsed.data.body, now)
    .run();

  return MyReportItemSchema.parse({
    id,
    kind: 'appeal',
    status: 'new',
    publicNote: null,
    createdAt: new Date(now * 1000).toISOString(),
    updatedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * POST /api/reports (`T-029` / `H6`):
 * Submits a member report or ticket into `queue_items`.
 */
export async function handleCreateReport(options: QueueRouteOptions): Promise<MyReportItem> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireMemberSession(options, now, true);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_reports_create',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: MEMBER_SUBMIT_LIMIT_PER_HOUR,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      userId: session.userId,
      detail: { route: 'POST /api/reports' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many report submissions. Please try again later.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = CreateReportRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid report payload',
    });
  }

  const insertQueue = await db
    .prepare(
      `INSERT INTO queue_items (kind, reporter_id, target_id, status, assignee_id, body, public_note, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'new', NULL, ?4, NULL, ?5, ?5)`,
    )
    .bind(parsed.data.kind, session.userId, parsed.data.targetUserId ?? null, parsed.data.body, now)
    .run();
  const id = Number(insertQueue.meta.last_row_id ?? 1);

  return MyReportItemSchema.parse({
    id,
    kind: parsed.data.kind,
    status: 'new',
    publicNote: null,
    createdAt: new Date(now * 1000).toISOString(),
    updatedAt: new Date(now * 1000).toISOString(),
  });
}

/**
 * GET /api/my/reports (`TB-022` / `BW-34`):
 * Returns strictly the signed-in member's own reports, appeals, and tickets with status and public staff note.
 */
export async function handleGetMyReports(options: QueueRouteOptions): Promise<MyReportsResponse> {
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const { db, pepper, session } = await requireMemberSession(options, now, false);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_my_reports',
    identifier: session.userId,
    salt: dailySalt(pepper, now),
    limit: MEMBER_READ_LIMIT_PER_MIN,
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

  const rows = await db
    .prepare(
      `SELECT id, kind, reporter_id, target_id, status, assignee_id, body, public_note, created_at, updated_at
       FROM queue_items WHERE reporter_id = ?1 ORDER BY updated_at DESC, id DESC LIMIT 50`,
    )
    .bind(session.userId)
    .all<QueueRow>();

  return MyReportsResponseSchema.parse({
    items: (rows.results ?? []).map(toMyReportItem),
  });
}

/**
 * GET /api/staff/queue (`T-029`, `BW-11`):
 * Staff-only queue list with optional `?status=` and `?kind=` filters.
 */
export async function handleGetStaffQueue(
  options: QueueRouteOptions,
): Promise<StaffQueueListResponse> {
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

  const url = new URL(options.request.url);
  const rawStatus = url.searchParams.get('status');
  const rawKind = url.searchParams.get('kind');

  const statusFilter = rawStatus ? QueueStatusSchema.safeParse(rawStatus) : null;
  if (statusFilter && !statusFilter.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid status filter' });
  }
  const kindFilter = rawKind ? QueueKindSchema.safeParse(rawKind) : null;
  if (kindFilter && !kindFilter.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid kind filter' });
  }

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (statusFilter?.success) {
    binds.push(statusFilter.data);
    clauses.push(`status = ?${binds.length}`);
  }
  if (kindFilter?.success) {
    binds.push(kindFilter.data);
    clauses.push(`kind = ?${binds.length}`);
  }
  binds.push(STAFF_QUEUE_LIMIT);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT id, kind, reporter_id, target_id, status, assignee_id, body, public_note, created_at, updated_at
               FROM queue_items ${whereSql} ORDER BY id DESC LIMIT ?${binds.length}`;

  const rows = await options.db
    .prepare(sql)
    .bind(...binds)
    .all<QueueRow>();

  return StaffQueueListResponseSchema.parse({
    items: (rows.results ?? []).map(toStaffQueueItem),
  });
}

/**
 * PATCH /api/staff/queue/:id (`T-029`, `TB-022`, `BW-11`, `BW-34`):
 * Staff-only update of queue status (`new` / `working` / `done`), assignee, and public note (<= 300 chars).
 */
export async function handlePatchStaffQueueItem(
  options: QueueRouteOptions & { rawItemId: string },
): Promise<StaffQueueItem> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const itemId = Number(options.rawItemId);
  if (!Number.isInteger(itemId) || itemId < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid queue item ID' });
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

  const pepper = resolveRequiredPepper(options.env);
  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_staff_queue_patch',
    identifier: actor.id,
    salt: dailySalt(pepper, now),
    limit: 30,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: actor.id,
      detail: { route: 'PATCH /api/staff/queue/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many queue updates. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = UpdateQueueItemRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid queue update payload',
    });
  }

  const existing = await options.db
    .prepare(
      `SELECT id, kind, reporter_id, target_id, status, assignee_id, body, public_note, created_at, updated_at
       FROM queue_items WHERE id = ?1`,
    )
    .bind(itemId)
    .first<QueueRow>();
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Queue item not found' });
  }

  const nextStatus = parsed.data.status ?? existing.status;
  const nextAssignee =
    parsed.data.assigneeId !== undefined ? parsed.data.assigneeId : existing.assignee_id;
  const rawPublicNote =
    parsed.data.publicNote !== undefined ? parsed.data.publicNote : existing.public_note;
  const nextPublicNote = rawPublicNote && rawPublicNote.length > 0 ? rawPublicNote : null;

  await options.db
    .prepare(
      'UPDATE queue_items SET status = ?1, assignee_id = ?2, public_note = ?3, updated_at = ?4 WHERE id = ?5',
    )
    .bind(nextStatus, nextAssignee, nextPublicNote, now, itemId)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: actor.id,
    action: 'queue_item_updated',
    target: String(itemId),
    detail: {
      kind: existing.kind,
      previousStatus: existing.status,
      nextStatus,
      hasPublicNote: nextPublicNote !== null,
    },
    nowSeconds: () => now,
  });

  return toStaffQueueItem({
    ...existing,
    status: nextStatus,
    assignee_id: nextAssignee,
    public_note: nextPublicNote,
    updated_at: now,
  });
}
