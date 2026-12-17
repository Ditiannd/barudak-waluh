import {
  CachedQuotesDataSchema,
  DiscordQuoteChannelMessagesListSchema,
  MAX_FORM_BODY_BYTES,
  PublicQuoteItemSchema,
  QUOTES_CACHE_TTL_SECONDS,
  QUOTES_PUBLIC_LIMIT,
  QUOTES_RATE_LIMIT_PER_MIN,
  QUOTES_STAFF_LIMIT,
  QUOTES_STAFF_RATE_LIMIT_PER_MIN,
  QuotesResponseSchema,
  StaffQuoteItemSchema,
  StaffQuoteMutationResponseSchema,
  StaffQuotesListResponseSchema,
  StaffUpdateQuoteRequestSchema,
  extractCuratedChannelQuotes,
  type HubConfig,
  type PublicQuoteItem,
  type QuotesResponse,
  type StaffQuoteItem,
  type StaffQuoteMutationResponse,
  type StaffQuotesListResponse,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { createD1Cache } from '../cache/d1-cache';
import { discordFetch } from '../discord/client';
import { recordAuditLog, recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { isReadOnlyMode } from '../lib/kill-switch';
import { consumeRateLimit } from '../lib/rate-limit';

/** Cache-Control header required by docs/DESIGN.md §6.1 for GET /api/quotes. */
export const QUOTES_CACHE_CONTROL = 'public, s-maxage=300';
const SNOWFLAKE_RE = /^\d{17,20}$/;
const CHANNEL_SYNC_LIMIT = 30;
const STAFF_QUOTES_READ_LIMIT_PER_MIN = 60;
const textEncoder = new TextEncoder();

export interface QuotesRouteOptions {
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

interface QuoteRow {
  message_id: string;
  channel_id: string;
  author_id: string;
  author_name: string;
  content: string;
  hidden: number;
  created_at: number;
}

/** Shared D1 cache key for public GET /api/quotes responses. */
export function quotesCacheKey(guildId: string): string {
  return `quotes:public:${guildId}`;
}

/** Immediately invalidates the cached public quote wall after curation, moderation, or data deletion. */
export async function invalidateQuotesCache(
  db: D1Database | undefined,
  guildId: string,
): Promise<void> {
  if (!db) {
    return;
  }
  await db.prepare('DELETE FROM cache_entries WHERE key = ?1').bind(quotesCacheKey(guildId)).run();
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

function getClientIp(request: Request, environment: string): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) {
    return cfIp;
  }
  if (environment === 'production') {
    return 'unknown';
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded && forwarded.length > 0 ? forwarded : 'unknown';
}

function resolveDailySalt(
  env: Record<string, unknown>,
  environment: string,
  nowSeconds: number,
): string {
  const rawPepper =
    typeof env.SESSION_PEPPER === 'string' && env.SESSION_PEPPER.trim().length > 0
      ? env.SESSION_PEPPER.trim()
      : null;
  if (!rawPepper && environment === 'production') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Rate limit service is not configured',
    });
  }
  const utcDay = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  return `${utcDay}:${rawPepper ?? 'quotes-rate-limit'}`;
}

function getBotToken(env: Record<string, unknown>): string | null {
  const raw = env.DISCORD_BOT_TOKEN;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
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

function mapPublicQuoteRow(row: QuoteRow): PublicQuoteItem {
  return PublicQuoteItemSchema.parse({
    messageId: row.message_id,
    channelId: row.channel_id,
    authorName: row.author_name,
    content: row.content,
    createdAt: new Date(row.created_at * 1000).toISOString(),
  });
}

function mapStaffQuoteRow(row: QuoteRow): StaffQuoteItem {
  return StaffQuoteItemSchema.parse({
    messageId: row.message_id,
    channelId: row.channel_id,
    authorId: row.author_id,
    authorName: row.author_name,
    content: row.content,
    hidden: Number(row.hidden) !== 0,
    createdAt: new Date(row.created_at * 1000).toISOString(),
  });
}

async function queryVisibleQuotes(db: D1Database): Promise<PublicQuoteItem[]> {
  const rows = await db
    .prepare(
      `SELECT message_id, channel_id, author_id, author_name, content, hidden, created_at
       FROM quotes
       WHERE hidden = 0
       ORDER BY created_at DESC, message_id DESC
       LIMIT ?1`,
    )
    .bind(QUOTES_PUBLIC_LIMIT)
    .all<QuoteRow>();
  return (rows.results ?? []).map(mapPublicQuoteRow);
}

async function syncCuratedQuotesChannel(options: {
  db: D1Database;
  config: HubConfig;
  botToken: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<boolean> {
  const channelId = options.config.channels.quotes;
  if (!SNOWFLAKE_RE.test(channelId)) {
    return true;
  }
  try {
    const result = await discordFetch({
      path: `/channels/${channelId}/messages?limit=${CHANNEL_SYNC_LIMIT}`,
      auth: 'bot',
      botToken: options.botToken,
      schema: DiscordQuoteChannelMessagesListSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });

    const extracted = extractCuratedChannelQuotes(result.data, {
      channelId,
      hiddenMembers: options.config.discord.hiddenMembers,
      limit: CHANNEL_SYNC_LIMIT,
    });

    if (extracted.length > 0 && !(await isReadOnlyMode(options.db))) {
      // INSERT OR IGNORE preserves moderator `hidden = 1` decisions on previously synced quotes.
      await options.db.batch(
        extracted.map((q) =>
          options.db
            .prepare(
              `INSERT OR IGNORE INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)`,
            )
            .bind(q.messageId, q.channelId, q.authorId, q.authorName, q.content, q.createdAt),
        ),
      );
    }
    return true;
  } catch {
    // Discord channel sync is optional and must never break GET /api/quotes.
    return false;
  }
}

/**
 * GET /api/quotes (`T-023` / `D3`, `docs/DESIGN.md` §6.1):
 * Public, `60/min/IP` rate-limited, `Cache-Control: public, s-maxage=300`.
 * Optionally syncs curated human messages from `channels.quotes` via `discordFetch()` on cache refresh
 * (never breaking when Discord is unreachable) and returns visible (`hidden = 0`) quotes newest first.
 */
export async function handleGetQuotes(options: QuotesRouteOptions): Promise<QuotesResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const db = options.db;
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);

  const rl = await consumeRateLimit({
    db,
    namespace: 'api_quotes_get',
    identifier: getClientIp(options.request, options.environment),
    salt: resolveDailySalt(options.env, options.environment, now),
    limit: QUOTES_RATE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db,
      kind: 'rate_limit_hit',
      detail: { route: 'GET /api/quotes' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many quote requests. Please slow down.',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  let syncFailed = false;
  const botToken = getBotToken(options.env);
  const cache = createD1Cache({ db, nowSeconds: () => now });
  const cached = await cache.getOrFetch({
    key: quotesCacheKey(options.config.discord.guildId),
    ttlSeconds: QUOTES_CACHE_TTL_SECONDS,
    schema: CachedQuotesDataSchema,
    fetcher: async () => {
      if (botToken && SNOWFLAKE_RE.test(options.config.channels.quotes)) {
        const synced = await syncCuratedQuotesChannel({
          db,
          config: options.config,
          botToken,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        });
        if (!synced) {
          syncFailed = true;
        }
      }
      const quotes = await queryVisibleQuotes(db);
      return { quotes };
    },
  });

  return QuotesResponseSchema.parse({
    quotes: cached.data.quotes,
    updatedAt: cached.updatedAt,
    stale: cached.stale || syncFailed,
  });
}

/**
 * GET /api/staff/quotes (`T-023` / `D3`):
 * Live staff/owner-gated list of all curated quotes (both visible and hidden) for moderation.
 */
export async function handleGetStaffQuotes(
  options: QuotesRouteOptions,
): Promise<StaffQuotesListResponse> {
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
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_staff_quotes_get',
    identifier: authorized.user.id,
    salt: resolveDailySalt(options.env, options.environment, now),
    limit: STAFF_QUOTES_READ_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'GET /api/staff/quotes' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many staff quote requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const rows = await options.db
    .prepare(
      `SELECT message_id, channel_id, author_id, author_name, content, hidden, created_at
       FROM quotes
       ORDER BY created_at DESC, message_id DESC
       LIMIT ?1`,
    )
    .bind(QUOTES_STAFF_LIMIT)
    .all<QuoteRow>();

  return StaffQuotesListResponseSchema.parse({
    quotes: (rows.results ?? []).map(mapStaffQuoteRow),
  });
}

/**
 * PATCH /api/staff/quotes/:messageId (`T-023` / `D3`):
 * Live `staff` role + Origin + CSRF + `20/min/user` rate limit.
 * Toggles `hidden` (`0`/`1`), writes an immutable `audit_log` row, and invalidates the public cache.
 */
export async function handlePatchStaffQuote(
  options: QuotesRouteOptions & { rawMessageId: string },
): Promise<StaffQuoteMutationResponse> {
  assertCommunityEnabled(options.config);
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Database is unavailable' });
  }
  const messageId = options.rawMessageId.trim();
  if (!SNOWFLAKE_RE.test(messageId)) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid quote message ID',
    });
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
    namespace: 'api_staff_quotes_patch',
    identifier: authorized.user.id,
    salt: resolveDailySalt(options.env, options.environment, now),
    limit: QUOTES_STAFF_RATE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: authorized.user.id,
      detail: { route: 'PATCH /api/staff/quotes/:messageId' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many quote moderation updates',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const parsed = StaffUpdateQuoteRequestSchema.safeParse(await readBoundedJson(options.request));
  if (!parsed.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid quote moderation payload',
    });
  }

  const existing = await options.db
    .prepare(
      `SELECT message_id, channel_id, author_id, author_name, content, hidden, created_at
       FROM quotes
       WHERE message_id = ?1`,
    )
    .bind(messageId)
    .first<QuoteRow>();

  if (!existing) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Quote not found',
    });
  }

  const nextHiddenInt = parsed.data.hidden ? 1 : 0;
  await options.db
    .prepare('UPDATE quotes SET hidden = ?1 WHERE message_id = ?2')
    .bind(nextHiddenInt, messageId)
    .run();

  await invalidateQuotesCache(options.db, options.config.discord.guildId);

  await recordAuditLog({
    db: options.db,
    actorId: authorized.user.id,
    action: parsed.data.hidden ? 'quote_hidden' : 'quote_unhidden',
    target: messageId,
    detail: {
      previousHidden: Number(existing.hidden) !== 0,
      hidden: parsed.data.hidden,
    },
    nowSeconds: () => now,
  });

  return StaffQuoteMutationResponseSchema.parse({
    ok: true,
    quote: mapStaffQuoteRow({ ...existing, hidden: nextHiddenInt }),
  });
}
