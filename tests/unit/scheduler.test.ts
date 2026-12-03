import { describe, expect, it } from 'vitest';
import {
  computeRetentionCutoffDay,
  getZonedClockParts,
  resolveScheduledJobs,
} from '@barudak-waluh/shared';

describe('scheduler time branching (TB-016 / DESIGN.md §9)', () => {
  it('branches a single */5 cron trigger by local Asia/Jakarta time slots', () => {
    // 2026-12-03T17:05:00Z = 2026-12-04 00:05 WIB (Friday)
    const plusFive = getZonedClockParts(
      Math.floor(Date.UTC(2026, 11, 3, 17, 5, 0) / 1000),
      'Asia/Jakarta',
    );
    expect(plusFive).toEqual({ day: '2026-12-04', hour: 0, minute: 5, weekday: 5 });
    expect(resolveScheduledJobs(plusFive)).toEqual(['five_minute_checks']);

    // 2026-12-03T17:15:00Z = 2026-12-04 00:15 WIB
    const plusFifteen = getZonedClockParts(
      Math.floor(Date.UTC(2026, 11, 3, 17, 15, 0) / 1000),
      'Asia/Jakarta',
    );
    expect(resolveScheduledJobs(plusFifteen)).toEqual([
      'five_minute_checks',
      'hourly_stats_snapshot',
    ]);

    // 2026-12-04T02:00:00Z = 2026-12-04 09:00 WIB
    const hourly = getZonedClockParts(
      Math.floor(Date.UTC(2026, 11, 4, 2, 0, 0) / 1000),
      'Asia/Jakarta',
    );
    expect(resolveScheduledJobs(hourly)).toEqual([
      'five_minute_checks',
      'hourly_stats_snapshot',
      'hourly_maintenance',
    ]);

    // 2026-12-03T17:00:00Z = 2026-12-04 00:00 WIB (daily midnight)
    const midnight = getZonedClockParts(
      Math.floor(Date.UTC(2026, 11, 3, 17, 0, 0) / 1000),
      'Asia/Jakarta',
    );
    expect(midnight).toEqual({ day: '2026-12-04', hour: 0, minute: 0, weekday: 5 });
    expect(resolveScheduledJobs(midnight)).toEqual([
      'five_minute_checks',
      'hourly_stats_snapshot',
      'hourly_maintenance',
      'daily_midnight',
    ]);

    // 2026-12-06T13:00:00Z = 2026-12-06 20:00 WIB (Sunday 20:00)
    const sunday20 = getZonedClockParts(
      Math.floor(Date.UTC(2026, 11, 6, 13, 0, 0) / 1000),
      'Asia/Jakarta',
    );
    expect(sunday20).toEqual({ day: '2026-12-06', hour: 20, minute: 0, weekday: 0 });
    expect(resolveScheduledJobs(sunday20)).toEqual([
      'five_minute_checks',
      'hourly_stats_snapshot',
      'hourly_maintenance',
      'weekly_sunday_20',
    ]);
  });

  it('computes the 8-week (56-day) retention cutoff date in the configured timezone', () => {
    const nowSeconds = Math.floor(Date.UTC(2026, 11, 4, 10, 0, 0) / 1000);
    expect(computeRetentionCutoffDay(nowSeconds, 'Asia/Jakarta', 56)).toBe('2026-10-09');
  });
});
