import {
  AUDIT_LOG_DETAIL_MAX_CHARS,
  AUDIT_LOG_TARGET_MAX_CHARS,
  AuditLogQuerySchema,
  AuditLogResponseSchema,
  type AuditLogResponse,
  type HubConfig,
} from '@barudak-waluh/shared';
import { requireAuthorizedUser } from '../auth/guards';
import { redactSensitiveText } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import { AppError } from '../lib/errors';
import { sanitizeStructuredFields } from '../lib/logger';
import { consumeRateLimit } from '../lib/rate-limit';

/** Rate limit per docs/DESIGN.md §6.1: `GET /api/mod/audit` = 30/min/user. */
export const AUDIT_LOG_RATE_LIMIT_PER_MIN = 30;
const AVAILABLE_ACTIONS_LIMIT = 50;
const REDACTED_MARKER = '(redacted)';

const DISCORD_TOKEN_TRIPLE_RE = /\b[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const CONTROL_CHAR_STRIP_RE = /[\p{Cc}\p{Cf}]+/gu;

export interface AuditLogRouteOptions {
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

interface AuditLogRow {
  id: number;
  actor_id: string;
  action: string;
  target: string | null;
  detail: string | null;
  created_at: number;
}

function dailySalt(env: Record<string, unknown>, nowSeconds: number): string {
  const pepper = typeof env.SESSION_PEPPER === 'string' ? env.SESSION_PEPPER.trim() : '';
  return `${new Date(nowSeconds * 1000).toISOString().slice(0, 10)}:${pepper}`;
}

/**
 * Redacts tokens, webhook URLs, emails, raw IPv4 addresses, and control characters from text.
 */
export function redactAuditText(input: string): string {
  return redactSensitiveText(input)
    .replace(DISCORD_TOKEN_TRIPLE_RE, REDACTED_MARKER)
    .replace(EMAIL_RE, REDACTED_MARKER)
    .replace(IPV4_RE, REDACTED_MARKER)
    .replace(CONTROL_CHAR_STRIP_RE, ' ')
    .trim();
}

function scrubNestedStrings(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return REDACTED_MARKER;
  }
  if (typeof value === 'string') {
    return redactAuditText(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => scrubNestedStrings(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = scrubNestedStrings(entry, depth + 1);
    }
    return out;
  }
  return REDACTED_MARKER;
}

/**
 * Parses and defence-in-depth redacts a stored `audit_log.detail` column so secrets, tokens,
 * webhook URLs, or raw PII can never be returned by `GET /api/mod/audit`.
 */
export function redactAuditDetails(rawDetail: string | null): Record<string, unknown> | null {
  if (!rawDetail || rawDetail.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(rawDetail);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const sanitized = sanitizeStructuredFields(parsed as Record<string, unknown>);
      return scrubNestedStrings(sanitized) as Record<string, unknown>;
    }
  } catch {
    // Truncated or plain-text detail rows fall through to safe summary wrapping.
  }
  const safeSummary = redactAuditText(rawDetail).slice(0, AUDIT_LOG_DETAIL_MAX_CHARS);
  return safeSummary.length > 0 ? { summary: safeSummary } : null;
}

function buildWhereFilter(filters: {
  action: string | undefined;
  actorId: string | undefined;
  targetId: string | undefined;
}): { whereClause: string; params: string[] } {
  const conditions: string[] = [];
  const params: string[] = [];

  if (filters.action !== undefined) {
    conditions.push('action = ?');
    params.push(filters.action);
  }
  if (filters.actorId !== undefined) {
    conditions.push('actor_id = ?');
    params.push(filters.actorId);
  }
  if (filters.targetId !== undefined) {
    conditions.push('target = ?');
    params.push(filters.targetId);
  }

  return {
    whereClause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

/**
 * GET /api/mod/audit (`T-052` / `H4`):
 * Read-only, paginated, filterable audit log viewer gated on `modules.dashboard`,
 * live server-side `staff` (or `owner`) role check, and 30/min/user rate limiting.
 */
export async function handleGetAuditLog(options: AuditLogRouteOptions): Promise<AuditLogResponse> {
  if (!options.config.modules.dashboard) {
    throw new AppError({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Dashboard module is disabled',
    });
  }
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
    minimumRole: 'staff',
    requireCsrf: false,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  const rl = await consumeRateLimit({
    db: options.db,
    namespace: 'api_mod_audit_read',
    identifier: actor.id,
    salt: dailySalt(options.env, now),
    limit: AUDIT_LOG_RATE_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!rl.allowed) {
    await recordSecurityEvent({
      db: options.db,
      kind: 'rate_limit_hit',
      userId: actor.id,
      detail: { route: 'GET /api/mod/audit' },
      nowSeconds: () => now,
    });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many audit log requests',
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const url = new URL(options.request.url);
  const rawParams = Object.fromEntries(url.searchParams.entries());
  const parsedQuery = AuditLogQuerySchema.safeParse(rawParams);
  if (!parsedQuery.success) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid audit log query parameters',
    });
  }

  const { page, limit, action, actorId, targetId } = parsedQuery.data;
  const { whereClause, params } = buildWhereFilter({ action, actorId, targetId });
  const offset = (page - 1) * limit;

  const [countRow, listRes, actionsRes] = await Promise.all([
    options.db
      .prepare(`SELECT COUNT(*) AS total FROM audit_log ${whereClause}`)
      .bind(...params)
      .first<{ total: number }>(),
    options.db
      .prepare(
        `SELECT id, actor_id, action, target, detail, created_at
         FROM audit_log ${whereClause}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, limit, offset)
      .all<AuditLogRow>(),
    options.db
      .prepare('SELECT DISTINCT action FROM audit_log ORDER BY action ASC LIMIT ?')
      .bind(AVAILABLE_ACTIONS_LIMIT)
      .all<{ action: string }>(),
  ]);

  const total = Number(countRow?.total ?? 0);
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

  return AuditLogResponseSchema.parse({
    entries: (listRes.results ?? []).map((row) => ({
      id: row.id,
      actorId: String(row.actor_id),
      action: row.action,
      target: row.target ? redactAuditText(row.target).slice(0, AUDIT_LOG_TARGET_MAX_CHARS) : null,
      details: redactAuditDetails(row.detail),
      createdAt: new Date(row.created_at * 1000).toISOString(),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasPrev: page > 1 && totalPages > 0,
      hasNext: page < totalPages,
    },
    filters: {
      action: action ?? null,
      actorId: actorId ?? null,
      targetId: targetId ?? null,
    },
    availableActions: (actionsRes.results ?? [])
      .map((row) => row.action)
      .filter((item) => item.length > 0),
  });
}
