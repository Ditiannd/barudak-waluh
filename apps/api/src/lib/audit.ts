import { redactSensitiveText } from '../discord/client';
import { sanitizeStructuredFields } from './logger';

/** Retention periods from docs/SECURITY.md section 12. */
export const SECURITY_EVENTS_RETENTION_SECONDS = 90 * 24 * 60 * 60; // 90 days
export const AUDIT_LOG_RETENTION_SECONDS = 365 * 24 * 60 * 60; // 1 year

const MAX_DETAIL_JSON_CHARS = 1_000;
const SNOWFLAKE_RE = /^\d{17,20}$/;

export type SecurityEventKind =
  | 'login_success'
  | 'login_failure'
  | 'callback_anomaly'
  | 'session_revoked'
  | 'role_check_denied'
  | 'signature_failure'
  | 'rate_limit_hit'
  | 'webhook_failure'
  | 'flag_changed'
  | 'csp_violation'
  | 'bot_token_rejected'
  | 'quota_warning'
  | 'raid_detected'
  | 'job_failed'
  | 'mod_action_high_impact';

export interface RecordSecurityEventOptions {
  db: D1Database | undefined;
  kind: SecurityEventKind;
  userId?: string | null | undefined;
  detail?: Record<string, unknown> | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface RecordAuditLogOptions {
  db: D1Database | undefined;
  actorId: string;
  action: string;
  target?: string | null | undefined;
  detail?: Record<string, unknown> | undefined;
  nowSeconds?: (() => number) | undefined;
}

function encodeRedactedDetail(detail: Record<string, unknown> | undefined): string | null {
  if (!detail || Object.keys(detail).length === 0) {
    return null;
  }
  const sanitized = sanitizeStructuredFields(detail);
  const encoded = JSON.stringify(sanitized);
  if (encoded.length <= MAX_DETAIL_JSON_CHARS) {
    return encoded;
  }
  return `${encoded.slice(0, MAX_DETAIL_JSON_CHARS - 1)}…`;
}

function normalizeOptionalSnowflake(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return SNOWFLAKE_RE.test(trimmed) ? trimmed : null;
}

/**
 * Appends a redacted security event row to D1 `security_events` (kept 90 days, SECURITY.md §12).
 * Stores no personal data beyond an optional Discord user ID snowflake string.
 */
export async function recordSecurityEvent(options: RecordSecurityEventOptions): Promise<boolean> {
  if (!options.db) {
    return false;
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const userId = normalizeOptionalSnowflake(options.userId);
  const detailJson = encodeRedactedDetail(options.detail);

  await options.db
    .prepare(
      `INSERT INTO security_events (kind, user_id, detail, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(options.kind, userId, detailJson, now)
    .run();
  return true;
}

/**
 * Appends an immutable privileged-action record to D1 `audit_log` (kept 1 year, SECURITY.md §12).
 * Validates actorId and action, redacts all sensitive fields from detail, and never mutates prior rows.
 */
export async function recordAuditLog(options: RecordAuditLogOptions): Promise<boolean> {
  if (!options.db) {
    return false;
  }
  const actorId = options.actorId.trim();
  const action = options.action.trim();
  if (!actorId || !action) {
    throw new Error('Audit log requires non-empty actorId and action');
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const safeTarget = options.target
    ? redactSensitiveText(options.target.trim()).slice(0, 120)
    : null;
  const detailJson = encodeRedactedDetail(options.detail);

  await options.db
    .prepare(
      `INSERT INTO audit_log (actor_id, action, target, detail, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(actorId, action, safeTarget, detailJson, now)
    .run();
  return true;
}

/** Deletes security_events rows older than 90 days (docs/SECURITY.md §12). */
export async function purgeExpiredSecurityEvents(
  db: D1Database,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const cutoff = nowSeconds - SECURITY_EVENTS_RETENTION_SECONDS;
  const result = await db
    .prepare('DELETE FROM security_events WHERE created_at < ?')
    .bind(cutoff)
    .run();
  return result.meta.changes ?? 0;
}

/** Deletes audit_log rows older than 1 year (docs/SECURITY.md §12). */
export async function purgeExpiredAuditLog(
  db: D1Database,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const cutoff = nowSeconds - AUDIT_LOG_RETENTION_SECONDS;
  const result = await db.prepare('DELETE FROM audit_log WHERE created_at < ?').bind(cutoff).run();
  return result.meta.changes ?? 0;
}
