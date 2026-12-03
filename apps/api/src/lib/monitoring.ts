import type { HubConfig } from '@barudak-waluh/shared';
import { sendStaffAlert, type SendStaffAlertResult } from './alerts';
import { createLogger } from './logger';

/** Free-tier daily limits from docs/DESIGN.md section 9. */
export const FREE_TIER_LIMITS = {
  workerRequestsPerDay: 100_000,
  d1ReadsPerDay: 5_000_000,
  d1WritesPerDay: 100_000,
} as const;

/** Alert threshold from docs/PRODUCTION.md section 7 and docs/SECURITY.md section 12. */
export const QUOTA_WARNING_RATIO = 0.7;
export const QUOTA_CRITICAL_RATIO = 0.9;

export type D1HealthState = 'ok' | 'unconfigured' | 'error';

export interface HealthCheckResult {
  ok: boolean;
  checks: {
    d1: D1HealthState;
  };
}

export interface QuotaUsageSnapshot {
  workerRequests: number;
  d1Reads: number;
  d1Writes: number;
}

export interface QuotaCheckOptions {
  config: HubConfig;
  env: Record<string, unknown>;
  db?: D1Database | undefined;
  usage: QuotaUsageSnapshot;
  appVersion?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

export interface QuotaCheckResult {
  breached: boolean;
  ratios: {
    workerRequests: number;
    d1Reads: number;
    d1Writes: number;
  };
  alertResult?: SendStaffAlertResult | undefined;
}

export interface MonitoredJobOptions<T> {
  jobName: string;
  config: HubConfig;
  env: Record<string, unknown>;
  db?: D1Database | undefined;
  run: () => Promise<T>;
  appVersion?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * Probes D1 reachability with a lightweight SELECT 1 query for external uptime monitors.
 * Returns 'unconfigured' when no DB binding is attached (e.g. minimal local tests).
 */
export async function checkD1Health(db?: D1Database): Promise<HealthCheckResult> {
  if (!db) {
    return { ok: true, checks: { d1: 'unconfigured' } };
  }
  try {
    const row = await db.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    if (row?.ok === 1) {
      return { ok: true, checks: { d1: 'ok' } };
    }
    return { ok: false, checks: { d1: 'error' } };
  } catch {
    return { ok: false, checks: { d1: 'error' } };
  }
}

/**
 * Emits the structured hourly quota counter line and dispatches a deduplicated staff alert
 * when any free-tier daily quota reaches >= 70% (docs/PRODUCTION.md §7, docs/SECURITY.md §12).
 */
export async function checkQuotaThreshold(options: QuotaCheckOptions): Promise<QuotaCheckResult> {
  const logger = createLogger();
  const ratios = {
    workerRequests: options.usage.workerRequests / FREE_TIER_LIMITS.workerRequestsPerDay,
    d1Reads: options.usage.d1Reads / FREE_TIER_LIMITS.d1ReadsPerDay,
    d1Writes: options.usage.d1Writes / FREE_TIER_LIMITS.d1WritesPerDay,
  };

  logger.info('quota_counter', {
    workerRequests: options.usage.workerRequests,
    workerRequestsPct: Math.round(ratios.workerRequests * 100),
    d1Reads: options.usage.d1Reads,
    d1ReadsPct: Math.round(ratios.d1Reads * 100),
    d1Writes: options.usage.d1Writes,
    d1WritesPct: Math.round(ratios.d1Writes * 100),
  });

  const maxRatio = Math.max(ratios.workerRequests, ratios.d1Reads, ratios.d1Writes);
  if (maxRatio < QUOTA_WARNING_RATIO) {
    return { breached: false, ratios };
  }

  const severity = maxRatio >= QUOTA_CRITICAL_RATIO ? 'critical' : 'warning';
  const pct = Math.round(maxRatio * 100);
  const alertResult = await sendStaffAlert({
    config: options.config,
    env: options.env,
    db: options.db,
    kind: 'quota_warning',
    severity,
    summary: `Free-tier daily quota usage reached ${pct}% (threshold ${Math.round(QUOTA_WARNING_RATIO * 100)}%).`,
    detail: {
      workerRequests: options.usage.workerRequests,
      d1Reads: options.usage.d1Reads,
      d1Writes: options.usage.d1Writes,
      maxPercent: pct,
    },
    dedupeWindowSeconds: 3600,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: options.nowSeconds,
  });

  return { breached: true, ratios, alertResult };
}

/**
 * Executes a scheduled job with structured logging and automatic staff alerting on failure.
 * Re-throws the original error after recording the security event and dispatching the alert.
 */
export async function runMonitoredJob<T>(options: MonitoredJobOptions<T>): Promise<T> {
  const logger = createLogger();
  const startedMs = Date.now();
  try {
    const result = await options.run();
    logger.info('scheduled_job_completed', {
      job: options.jobName,
      durationMs: Date.now() - startedMs,
    });
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown_error';
    logger.error('scheduled_job_failed', {
      job: options.jobName,
      durationMs: Date.now() - startedMs,
      reason,
    });
    await sendStaffAlert({
      config: options.config,
      env: options.env,
      db: options.db,
      kind: 'job_failed',
      severity: 'critical',
      summary: `Scheduled job "${options.jobName}" failed.`,
      detail: {
        job: options.jobName,
        reason,
      },
      dedupeWindowSeconds: 600,
      appVersion: options.appVersion,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
      nowSeconds: options.nowSeconds,
    });
    throw error;
  }
}
