export type SchedulerJobName =
  | 'five_minute_checks'
  | 'hourly_stats_snapshot'
  | 'hourly_maintenance'
  | 'daily_midnight'
  | 'weekly_sunday_20';

export interface ZonedClockParts {
  day: string;
  hour: number;
  minute: number;
  /** 0 = Sunday .. 6 = Saturday in the configured timezone. */
  weekday: number;
}

/** Retention window for hourly_stats snapshots (8 weeks, docs/DESIGN.md section 7). */
export const HOURLY_STATS_RETENTION_DAYS = 56;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Extracts deterministic local date/time parts in the configured IANA timezone.
 * Falls back to UTC only if an invalid timezone string is supplied.
 */
export function getZonedClockParts(nowSeconds: number, timezone: string): ZonedClockParts {
  const date = new Date(nowSeconds * 1000);
  const effectiveTimeZone = (() => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(date);
      return timezone;
    } catch {
      return 'UTC';
    }
  })();

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: effectiveTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);

  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const year = byType.get('year') ?? '1970';
  const month = byType.get('month') ?? '01';
  const dayNum = byType.get('day') ?? '01';
  const rawHour = Number(byType.get('hour') ?? '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(byType.get('minute') ?? '0');
  const weekday = WEEKDAY_MAP[byType.get('weekday') ?? 'Sun'] ?? 0;

  return {
    day: `${year}-${month}-${dayNum}`,
    hour,
    minute,
    weekday,
  };
}

/**
 * Branches the single 5-minute Cloudflare Cron Trigger into due jobs
 * per docs/DESIGN.md section 9 (every 5 min, 15 min, hourly, daily midnight, weekly Sunday 20:00).
 */
export function resolveScheduledJobs(parts: ZonedClockParts): SchedulerJobName[] {
  const jobs: SchedulerJobName[] = ['five_minute_checks'];

  if (parts.minute % 15 === 0) {
    jobs.push('hourly_stats_snapshot');
  }
  if (parts.minute === 0) {
    jobs.push('hourly_maintenance');
  }
  if (parts.hour === 0 && parts.minute === 0) {
    jobs.push('daily_midnight');
  }
  if (parts.weekday === 0 && parts.hour === 20 && parts.minute === 0) {
    jobs.push('weekly_sunday_20');
  }

  return jobs;
}

/**
 * Computes the inclusive cutoff `YYYY-MM-DD` date string `retentionDays` ago in the configured timezone.
 */
export function computeRetentionCutoffDay(
  nowSeconds: number,
  timezone: string,
  retentionDays: number = HOURLY_STATS_RETENTION_DAYS,
): string {
  const cutoffSeconds = nowSeconds - Math.max(0, retentionDays) * 86_400;
  return getZonedClockParts(cutoffSeconds, timezone).day;
}
