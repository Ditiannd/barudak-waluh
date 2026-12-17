import {
  ALLOWED_IMAGE_MIME_TYPES,
  CreateShowcaseClipRequestSchema,
  MAX_FORM_BODY_BYTES,
  MEDIA_KEY_RE,
  R2_STORAGE_WARNING_BYTES,
  SHOWCASE_DAILY_UPLOAD_LIMIT,
  SHOWCASE_MAX_IMAGE_BYTES,
  ShowcaseItemSchema,
  ShowcaseListResponseSchema,
  ShowcaseMutationResponseSchema,
  StaffReviewShowcaseRequestSchema,
  buildRandomMediaKey,
  parseAllowedClipUrl,
  sanitizeShowcaseCaption,
  z,
  type AllowedImageMimeType,
  type HubConfig,
  type ShowcaseItem,
  type ShowcaseListResponse,
  type ShowcaseMutationResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { fetchLiveMemberProfile } from '../auth/oauth';
import { resolveAuthenticatedSession } from '../auth/sessions';
import { DiscordApiError, discordFetch } from '../discord/client';
import { sendStaffAlert } from '../lib/alerts';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import {
  deleteMediaObject,
  reencodeAndStripImage,
  storeMediaObject,
  type CloudflareImagesBinding,
  type ImageReencodeFn,
} from '../lib/media-storage';
import { consumeRateLimit, peekRateLimit } from '../lib/rate-limit';

const SNOWFLAKE_RE = /^\d{17,20}$/;
const textEncoder = new TextEncoder();
const SHOWCASE_LIST_LIMIT = 30;
const SHOWCASE_STAFF_LIST_LIMIT = 50;
const AnyDiscordSuccessSchema = z.unknown();

export interface ShowcaseRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  mediaBucket?: R2Bucket | undefined;
  imagesBinding?: CloudflareImagesBinding | undefined;
  reencodeImage?: ImageReencodeFn | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface ShowcaseRow {
  id: number;
  author_id: string;
  kind: string;
  r2_key: string | null;
  content_type: string | null;
  size_bytes: number;
  url: string | null;
  caption: string;
  status: string;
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

function parseShowcaseId(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid showcase item ID' });
  }
  return parsed;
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

function mapShowcaseRow(row: ShowcaseRow): ShowcaseItem {
  const clipParsed = row.kind === 'clip' && row.url ? parseAllowedClipUrl(row.url) : null;
  const status =
    row.status === 'approved' || row.status === 'rejected' ? row.status : ('pending' as const);
  return ShowcaseItemSchema.parse({
    id: row.id,
    authorId: row.author_id,
    kind: row.kind === 'image' ? 'image' : 'clip',
    imageUrl: row.kind === 'image' && row.r2_key ? `/api/media/${row.r2_key}` : null,
    clipUrl: clipParsed?.url ?? null,
    clipProvider: clipParsed?.provider ?? null,
    caption: row.caption,
    status,
    createdAt: row.created_at,
  });
}

async function maybeAlertStorageGrowth(options: {
  db: D1Database;
  config: HubConfig;
  env: Record<string, unknown>;
  appVersion: string;
  now: number;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  const row = await options.db
    .prepare(
      "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM showcase WHERE status != 'rejected'",
    )
    .first<{ total: number }>();
  const totalBytes = Number(row?.total ?? 0);
  if (totalBytes >= R2_STORAGE_WARNING_BYTES) {
    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      kind: 'quota_warning',
      severity: 'warning',
      summary: `R2 showcase storage reached ${(totalBytes / (1024 * 1024 * 1024)).toFixed(2)} GB (>= 70% of 10 GB free tier).`,
      detail: { totalBytes, thresholdBytes: R2_STORAGE_WARNING_BYTES },
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: () => options.now,
    }).catch(() => {});
  }
}

/**
 * GET /api/showcase (`TB-027` / `BW-31`):
 * Lists approved showcase items publicly. Authenticated members also receive their own
 * pending items so they can track approval status in their dashboard.
 */
export async function handleGetShowcase(
  options: ShowcaseRouteOptions,
): Promise<{ payload: ShowcaseListResponse; isAuthenticated: boolean }> {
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

  const rows = viewerId
    ? await options.db
        .prepare(
          `SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at
           FROM showcase
           WHERE status = 'approved' OR (author_id = ?1 AND status = 'pending')
           ORDER BY created_at DESC
           LIMIT ?2`,
        )
        .bind(viewerId, SHOWCASE_LIST_LIMIT)
        .all<ShowcaseRow>()
    : await options.db
        .prepare(
          `SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at
           FROM showcase
           WHERE status = 'approved'
           ORDER BY created_at DESC
           LIMIT ?1`,
        )
        .bind(SHOWCASE_LIST_LIMIT)
        .all<ShowcaseRow>();

  return {
    payload: ShowcaseListResponseSchema.parse({
      items: (rows.results ?? []).map(mapShowcaseRow),
    }),
    isAuthenticated: viewerId !== null,
  };
}

/**
 * POST /api/showcase (`TB-027` / `BW-31`):
 * Accepts a YouTube/Twitch clip link (`application/json`) or a PNG/JPEG/WebP screenshot
 * (`multipart/form-data`, <= 5 MB, <= 4000 px, re-encoded & stripped to <= 1600 px WebP in R2).
 * Enforces 3 uploads/day/member and creates items as `status = 'pending'` awaiting staff approval.
 */
export async function handleCreateShowcase(
  options: ShowcaseRouteOptions,
): Promise<ShowcaseMutationResponse> {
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

  const salt = dailySalt(options.env, now);

  // Short-window burst guard protects multipart parsing and IMAGES binding against rapid flooding
  // without locking members out for 24 hours when an upload fails format/size validation.
  const burstRl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_showcase_create_burst',
    identifier: authorized.user.id,
    salt,
    limit: 15,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!burstRl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/showcase', scope: 'burst' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many showcase attempts, please wait a moment',
      retryAfter: burstRl.retryAfterSeconds,
    });
  }

  // Reject exhausted 3/day quota before reading multipart bytes or invoking Cloudflare IMAGES.
  const dailyPrecheck = await peekRateLimit({
    db: options.db,
    namespace: 'api_showcase_create_daily',
    identifier: authorized.user.id,
    salt,
    limit: SHOWCASE_DAILY_UPLOAD_LIMIT,
    windowSeconds: 86_400,
    nowSeconds: () => now,
  });
  if (!dailyPrecheck.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/showcase' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Daily showcase limit reached (3 uploads per day)',
      retryAfter: dailyPrecheck.retryAfterSeconds,
    });
  }

  const consumeDailyQuotaOrThrow = async (): Promise<void> => {
    const dailyRl = await consumeRateLimit({
      db: options.db,
      namespace: 'api_showcase_create_daily',
      identifier: authorized.user.id,
      salt,
      limit: SHOWCASE_DAILY_UPLOAD_LIMIT,
      windowSeconds: 86_400,
      nowSeconds: () => now,
    });
    if (!dailyRl.allowed) {
      await recordSecurityEvent({
        db: options.db,
        kind: 'rate_limit_hit',
        userId: authorized.user.id,
        detail: { route: 'POST /api/showcase' },
        nowSeconds: () => now,
      });
      throw new AppError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Daily showcase limit reached (3 uploads per day)',
        retryAfter: dailyRl.retryAfterSeconds,
      });
    }
  };

  const contentType = (options.request.headers.get('content-type') ?? '').toLowerCase();

  if (contentType.includes('multipart/form-data')) {
    if (!options.mediaBucket) {
      throw new AppError({
        status: 503,
        code: 'UNAVAILABLE',
        message: 'Media storage bucket is not configured',
      });
    }
    let formData: FormData;
    try {
      formData = await options.request.formData();
    } catch {
      throw new AppError({
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Invalid multipart upload form',
      });
    }
    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof Blob)) {
      throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Image file is required' });
    }
    if (fileEntry.size > SHOWCASE_MAX_IMAGE_BYTES) {
      throw new AppError({
        status: 413,
        code: 'BAD_REQUEST',
        message: 'Uploaded image exceeds 5 MB limit',
      });
    }
    const rawCaption = formData.get('caption');
    const safeCaption = sanitizeShowcaseCaption(typeof rawCaption === 'string' ? rawCaption : '');
    const rawBytes = new Uint8Array(await fileEntry.arrayBuffer());

    const processed = await reencodeAndStripImage({
      bytes: rawBytes,
      images: options.imagesBinding,
      reencodeFn: options.reencodeImage,
    });

    await consumeDailyQuotaOrThrow();

    const r2Key = buildRandomMediaKey('showcase', processed.extension);
    await storeMediaObject({
      bucket: options.mediaBucket,
      key: r2Key,
      bytes: processed.bytes,
      contentType: processed.contentType,
    });

    let id: number;
    try {
      const insertRes = await options.db
        .prepare(
          `INSERT INTO showcase (author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at)
           VALUES (?1, 'image', ?2, ?3, ?4, NULL, ?5, 'pending', ?6)`,
        )
        .bind(
          authorized.user.id,
          r2Key,
          processed.contentType,
          processed.sizeBytes,
          safeCaption,
          now,
        )
        .run();
      id = Number(insertRes.meta.last_row_id ?? 1);
    } catch (err) {
      await deleteMediaObject(options.mediaBucket, r2Key);
      throw err;
    }

    await maybeAlertStorageGrowth({
      db: options.db,
      config: options.config,
      env: options.env,
      appVersion: options.appVersion,
      now,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });

    const created = await options.db
      .prepare(
        'SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at FROM showcase WHERE id = ?1',
      )
      .bind(id)
      .first<ShowcaseRow>();
    if (!created) {
      throw new AppError({
        status: 500,
        code: 'INTERNAL',
        message: 'Failed to load showcase item',
      });
    }
    return ShowcaseMutationResponseSchema.parse({ ok: true, item: mapShowcaseRow(created) });
  }

  if (!contentType.includes('application/json')) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Content-Type must be application/json or multipart/form-data',
    });
  }

  const parsed = CreateShowcaseClipRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid clip submission payload',
    });
  }
  const clip = parseAllowedClipUrl(parsed.data.url);
  if (!clip) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Clip URL must be an HTTPS YouTube or Twitch link',
    });
  }
  const safeCaption = sanitizeShowcaseCaption(parsed.data.caption ?? '');

  await consumeDailyQuotaOrThrow();

  const insertRes = await options.db
    .prepare(
      `INSERT INTO showcase (author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at)
       VALUES (?1, 'clip', NULL, NULL, 0, ?2, ?3, 'pending', ?4)`,
    )
    .bind(authorized.user.id, clip.url, safeCaption, now)
    .run();
  const id = Number(insertRes.meta.last_row_id ?? 1);

  const created = await options.db
    .prepare(
      'SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at FROM showcase WHERE id = ?1',
    )
    .bind(id)
    .first<ShowcaseRow>();
  if (!created) {
    throw new AppError({ status: 500, code: 'INTERNAL', message: 'Failed to load showcase item' });
  }
  return ShowcaseMutationResponseSchema.parse({ ok: true, item: mapShowcaseRow(created) });
}

/**
 * GET /api/media/:prefix/:filename (`T-050`, `TB-027`, `SECURITY.md` §6):
 * Serves R2 objects strictly through the Worker with exact `Content-Type` and `nosniff`.
 * Unapproved `showcase/*` objects are visible ONLY to their author or live-verified staff/owner.
 */
export async function handleServeMedia(
  options: ShowcaseRouteOptions & { rawKey: string },
): Promise<Response> {
  if (!MEDIA_KEY_RE.test(options.rawKey)) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
  }
  if (!options.db || !options.mediaBucket) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Media service unavailable' });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  let isPrivateAccess = false;

  if (options.rawKey.startsWith('showcase/')) {
    assertCommunityEnabled(options.config);
    const row = await options.db
      .prepare('SELECT author_id, status FROM showcase WHERE r2_key = ?1')
      .bind(options.rawKey)
      .first<{ author_id: string; status: string }>();
    if (!row || row.status === 'rejected') {
      throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
    }
    if (row.status !== 'approved') {
      isPrivateAccess = true;
      const pepper =
        typeof options.env.SESSION_PEPPER === 'string' ? options.env.SESSION_PEPPER.trim() : '';
      const sess = pepper
        ? await resolveAuthenticatedSession(options.request, {
            db: options.db,
            pepper,
            environment: options.environment,
            nowSeconds: now,
          })
        : null;
      if (!sess) {
        throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
      }
      if (sess.userId !== row.author_id) {
        const botToken = getBotToken(options.env);
        const live = botToken
          ? await fetchLiveMemberProfile({
              userId: sess.userId,
              config: options.config,
              botToken,
              db: options.db,
              appVersion: options.appVersion,
              fetchFn: options.fetchFn,
              sleepFn: options.sleepFn,
              nowSeconds: () => now,
            }).catch(() => null)
          : null;
        if (!live || (live.role !== 'staff' && live.role !== 'owner')) {
          throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
        }
      }
    }
  } else {
    const mediaRow = await options.db
      .prepare('SELECT r2_key FROM media WHERE r2_key = ?1')
      .bind(options.rawKey)
      .first<{ r2_key: string }>();
    if (!mediaRow) {
      throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
    }
  }

  const obj = await options.mediaBucket.get(options.rawKey);
  if (!obj) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Media object not found' });
  }
  const rawMime = obj.httpMetadata?.contentType ?? '';
  const contentType: AllowedImageMimeType = (
    ALLOWED_IMAGE_MIME_TYPES as readonly string[]
  ).includes(rawMime)
    ? (rawMime as AllowedImageMimeType)
    : 'image/webp';
  const cacheControl = isPrivateAccess
    ? 'private, no-store'
    : options.rawKey.startsWith('showcase/')
      ? 'public, max-age=300, s-maxage=300'
      : 'public, max-age=86400, immutable';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cacheControl,
    },
  });
}

/**
 * DELETE /api/showcase/:id (`TB-027` / `BW-31`):
 * Author can delete their own item; staff/owner can delete any item (audited).
 * Deletes both D1 row and underlying R2 object.
 */
export async function handleDeleteShowcase(
  options: ShowcaseRouteOptions & { rawId: string },
): Promise<{ ok: true; deletedId: number }> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const id = parseShowcaseId(options.rawId);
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
    namespace: 'api_showcase_delete',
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
      detail: { route: 'DELETE /api/showcase/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await options.db
    .prepare('SELECT id, author_id, r2_key FROM showcase WHERE id = ?1')
    .bind(id)
    .first<{ id: number; author_id: string; r2_key: string | null }>();
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Showcase item not found' });
  }
  const isStaff = authorized.user.role === 'staff' || authorized.user.role === 'owner';
  if (existing.author_id !== authorized.user.id && !isStaff) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only the author or staff can delete this item',
    });
  }

  await deleteMediaObject(options.mediaBucket, existing.r2_key);
  await options.db.prepare('DELETE FROM showcase WHERE id = ?1').bind(id).run();

  if (isStaff && existing.author_id !== authorized.user.id) {
    await recordAuditLog({
      db: options.db,
      actorId: authorized.user.id,
      action: 'showcase_deleted_by_staff',
      target: String(id),
      detail: { authorId: existing.author_id },
      nowSeconds: () => now,
    });
  }

  return { ok: true, deletedId: id };
}

/**
 * POST /api/showcase/:id/report (`TB-027` / `BW-31`):
 * Moves an approved showcase item back to `pending` (immediately removing it from public view)
 * and creates a staff queue report item (`BARUDAK-WALUH.md` §7).
 */
export async function handleReportShowcase(
  options: ShowcaseRouteOptions & { rawId: string },
): Promise<ShowcaseMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const id = parseShowcaseId(options.rawId);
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
    namespace: 'api_showcase_report',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 5,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'POST /api/showcase/:id/report' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many report requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const existing = await options.db
    .prepare(
      'SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at FROM showcase WHERE id = ?1',
    )
    .bind(id)
    .first<ShowcaseRow>();
  if (!existing || existing.status !== 'approved') {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Approved showcase item not found',
    });
  }

  await options.db.prepare("UPDATE showcase SET status = 'pending' WHERE id = ?1").bind(id).run();

  await options.db
    .prepare(
      `INSERT INTO queue_items (kind, status, reporter_id, body, created_at, updated_at)
       VALUES ('report', 'new', ?1, ?2, ?3, ?3)`,
    )
    .bind(authorized.user.id, `Showcase item #${id} reported for staff review.`, now)
    .run();

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: 'showcase_reported',
    target: String(id),
    detail: { authorId: existing.author_id },
    nowSeconds: () => now,
  });

  return ShowcaseMutationResponseSchema.parse({
    ok: true,
    item: mapShowcaseRow({ ...existing, status: 'pending' }),
  });
}

/** GET /api/staff/showcase (`TB-027` / `BW-31`): lists pending items for staff approval. */
export async function handleStaffGetShowcase(
  options: ShowcaseRouteOptions,
): Promise<ShowcaseListResponse> {
  assertCommunityEnabled(options.config);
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
    .prepare(
      `SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at
       FROM showcase
       WHERE status = 'pending'
       ORDER BY created_at ASC
       LIMIT ?1`,
    )
    .bind(SHOWCASE_STAFF_LIST_LIMIT)
    .all<ShowcaseRow>();

  return ShowcaseListResponseSchema.parse({
    items: (rows.results ?? []).map(mapShowcaseRow),
  });
}

/**
 * PATCH /api/staff/showcase/:id (`TB-027` / `BW-31`):
 * Staff/Owner approves (publishes & posts to `channels.media` with `allowed_mentions` none)
 * or rejects (deletes R2 object immediately) a pending showcase item, recording `audit_log`.
 */
export async function handleStaffReviewShowcase(
  options: ShowcaseRouteOptions & { rawId: string },
): Promise<ShowcaseMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const id = parseShowcaseId(options.rawId);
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
    namespace: 'api_staff_showcase_review',
    identifier: authorized.user.id,
    salt: dailySalt(options.env, now),
    limit: 30,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'PATCH /api/staff/showcase/:id' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many review requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = StaffReviewShowcaseRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid review status' });
  }

  const existing = await options.db
    .prepare(
      'SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at FROM showcase WHERE id = ?1',
    )
    .bind(id)
    .first<ShowcaseRow>();
  if (!existing) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Showcase item not found' });
  }
  if (existing.status !== 'pending') {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Only pending showcase items can be reviewed',
    });
  }

  if (parsed.data.status === 'rejected') {
    await deleteMediaObject(options.mediaBucket, existing.r2_key);
    await options.db
      .prepare(
        "UPDATE showcase SET status = 'rejected', r2_key = NULL, size_bytes = 0, reviewed_by = ?1, reviewed_at = ?2 WHERE id = ?3",
      )
      .bind(authorized.user.id, now, id)
      .run();
  } else {
    await options.db
      .prepare(
        "UPDATE showcase SET status = 'approved', reviewed_by = ?1, reviewed_at = ?2 WHERE id = ?3",
      )
      .bind(authorized.user.id, now, id)
      .run();

    const mediaChannelId = options.config.channels.media;
    const botToken = getBotToken(options.env);
    if (SNOWFLAKE_RE.test(mediaChannelId) && botToken) {
      const baseUrl = options.config.site.url.replace(/\/+$/, '');
      const linkLine =
        existing.kind === 'clip' && existing.url
          ? existing.url
          : existing.r2_key
            ? `${baseUrl}/api/media/${existing.r2_key}`
            : `${baseUrl}/dashboard`;
      const captionLine = existing.caption ? `${existing.caption}\n` : '';
      try {
        await discordFetch({
          path: `/channels/${mediaChannelId}/messages`,
          method: 'POST',
          auth: 'bot',
          botToken,
          body: {
            content: `**Showcase baru (#${id})**\n${captionLine}${linkLine}`,
            allowed_mentions: { parse: [] },
          },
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
  }

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: parsed.data.status === 'approved' ? 'showcase_approved' : 'showcase_rejected',
    target: String(id),
    detail: { authorId: existing.author_id, kind: existing.kind },
    nowSeconds: () => now,
  });

  const updated = await options.db
    .prepare(
      'SELECT id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at FROM showcase WHERE id = ?1',
    )
    .bind(id)
    .first<ShowcaseRow>();
  if (!updated) {
    throw new AppError({ status: 404, code: 'NOT_FOUND', message: 'Showcase item not found' });
  }
  return ShowcaseMutationResponseSchema.parse({ ok: true, item: mapShowcaseRow(updated) });
}
