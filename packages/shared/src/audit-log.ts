import { z } from './zod-setup';

/** Default and bounded pagination settings for GET /api/mod/audit (`T-052` / `H4`). */
export const AUDIT_LOG_DEFAULT_PAGE = 1;
export const AUDIT_LOG_MAX_PAGE = 1_000;
export const AUDIT_LOG_DEFAULT_LIMIT = 20;
export const AUDIT_LOG_MIN_LIMIT = 1;
export const AUDIT_LOG_MAX_LIMIT = 50;

export const AUDIT_LOG_ACTION_MAX_CHARS = 64;
export const AUDIT_LOG_ACTOR_MAX_CHARS = 64;
export const AUDIT_LOG_TARGET_MAX_CHARS = 120;
export const AUDIT_LOG_DETAIL_MAX_CHARS = 1_000;

/**
 * Valid audit-log action identifier (e.g. `mod_timeout`, `owner_flag_updated`, `site_content_updated`).
 */
export const AUDIT_LOG_ACTION_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/i;

/**
 * Valid actor ID filter: Discord snowflake string (17–20 digits, R5) or allow-listed system actor
 * (`scheduler`, `system`). Never accepts numeric types so Discord IDs remain strictly strings.
 */
export const AUDIT_LOG_ACTOR_ID_RE = /^(?:\d{17,20}|scheduler|system)$/;

/** Control and bidirectional-override character strip regex. */
const CONTROL_CHAR_RE = /[\p{Cc}\p{Cf}]/u;

function parseOptionalFilterString(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parseBoundedIntQuery(defaultValue: number, min: number, max: number) {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return defaultValue;
      }
      if (!/^\d+$/.test(trimmed)) {
        return Number.NaN;
      }
      return Number(trimmed);
    }
    return value;
  }, z.number().int().min(min).max(max));
}

/**
 * Validated query parameters for `GET /api/mod/audit`.
 * Rejects unknown keys, numeric IDs (R5), out-of-range pagination, and malformed filters.
 */
export const AuditLogQuerySchema = z
  .object({
    page: parseBoundedIntQuery(AUDIT_LOG_DEFAULT_PAGE, 1, AUDIT_LOG_MAX_PAGE),
    limit: parseBoundedIntQuery(AUDIT_LOG_DEFAULT_LIMIT, AUDIT_LOG_MIN_LIMIT, AUDIT_LOG_MAX_LIMIT),
    action: z.preprocess(
      parseOptionalFilterString,
      z.string().max(AUDIT_LOG_ACTION_MAX_CHARS).regex(AUDIT_LOG_ACTION_RE).optional(),
    ),
    actorId: z.preprocess(
      parseOptionalFilterString,
      z.string().max(AUDIT_LOG_ACTOR_MAX_CHARS).regex(AUDIT_LOG_ACTOR_ID_RE).optional(),
    ),
    targetId: z.preprocess(
      parseOptionalFilterString,
      z
        .string()
        .min(1)
        .max(AUDIT_LOG_TARGET_MAX_CHARS)
        .refine((val) => !CONTROL_CHAR_RE.test(val), 'targetId must not contain control characters')
        .optional(),
    ),
  })
  .strict();

export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;

/** Single read-only audit log entry with Discord IDs strictly preserved as strings (R5). */
export const AuditLogEntrySchema = z
  .object({
    id: z.number().int().positive(),
    actorId: z.string().min(1).max(AUDIT_LOG_ACTOR_MAX_CHARS),
    action: z.string().min(1).max(AUDIT_LOG_ACTION_MAX_CHARS),
    target: z.string().max(AUDIT_LOG_TARGET_MAX_CHARS).nullable(),
    details: z.record(z.string(), z.unknown()).nullable(),
    createdAt: z.string().datetime(),
  })
  .strict();

export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

/** Pagination metadata for `GET /api/mod/audit`. */
export const AuditLogPaginationSchema = z
  .object({
    page: z.number().int().min(1),
    limit: z.number().int().min(AUDIT_LOG_MIN_LIMIT).max(AUDIT_LOG_MAX_LIMIT),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    hasNext: z.boolean(),
    hasPrev: z.boolean(),
  })
  .strict();

export type AuditLogPagination = z.infer<typeof AuditLogPaginationSchema>;

/** Active filter summary echoed back by `GET /api/mod/audit`. */
export const AuditLogFiltersSchema = z
  .object({
    action: z.string().max(AUDIT_LOG_ACTION_MAX_CHARS).nullable(),
    actorId: z.string().max(AUDIT_LOG_ACTOR_MAX_CHARS).nullable(),
    targetId: z.string().max(AUDIT_LOG_TARGET_MAX_CHARS).nullable(),
  })
  .strict();

export type AuditLogFilters = z.infer<typeof AuditLogFiltersSchema>;

/** Full response envelope for `GET /api/mod/audit` (`T-052` / `H4`). */
export const AuditLogResponseSchema = z
  .object({
    entries: z.array(AuditLogEntrySchema),
    pagination: AuditLogPaginationSchema,
    filters: AuditLogFiltersSchema,
    availableActions: z.array(z.string().min(1).max(AUDIT_LOG_ACTION_MAX_CHARS)),
  })
  .strict();

export type AuditLogResponse = z.infer<typeof AuditLogResponseSchema>;
