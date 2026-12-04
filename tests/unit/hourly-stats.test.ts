import { describe, expect, it } from 'vitest';
import { aggregateHourlyStats, type RawHourlyStatRow } from '@barudak-waluh/shared';

const UPDATED_AT = '2026-12-04T04:00:00.000Z';

describe('Hourly stats aggregator & 7-day gate (TB-017 / BW-23)', () => {
  it('returns ready=false and empty hours when fewer than 7 distinct days are recorded', () => {
    const rows: RawHourlyStatRow[] = [];
    for (let d = 1; d <= 6; d += 1) {
      rows.push({
        day: `2026-11-2${d}`,
        hour: 20,
        people_online: 18,
        voice_people: 6,
      });
    }

    const result = aggregateHourlyStats(rows, { timezone: 'Asia/Jakarta', updatedAt: UPDATED_AT });
    expect(result.ready).toBe(false);
    expect(result.daysCollected).toBe(6);
    expect(result.minDaysRequired).toBe(7);
    expect(result.hours).toEqual([]);
    expect(result.busiestWindow).toBeNull();
  });

  it('computes 24-hour averages, height levels, and 3 busiest consecutive hours once 7+ days exist', () => {
    const rows: RawHourlyStatRow[] = [];
    for (let d = 1; d <= 7; d += 1) {
      rows.push({ day: `2026-11-2${d}`, hour: 10, people_online: 5, voice_people: 1 });
      rows.push({ day: `2026-11-2${d}`, hour: 19, people_online: 20, voice_people: 6 });
      rows.push({ day: `2026-11-2${d}`, hour: 20, people_online: 24, voice_people: 8 });
      rows.push({ day: `2026-11-2${d}`, hour: 21, people_online: 22, voice_people: 7 });
    }

    const result = aggregateHourlyStats(rows, { timezone: 'Asia/Jakarta', updatedAt: UPDATED_AT });
    expect(result.ready).toBe(true);
    expect(result.daysCollected).toBe(7);
    expect(result.hours).toHaveLength(24);
    expect(result.busiestWindow).toEqual({
      startHour: 19,
      endHour: 22,
      avgOnline: 22,
    });
    expect(result.hours[20]?.heightLevel).toBe(10);
    expect(result.hours[19]?.isPeak).toBe(true);
    expect(result.hours[20]?.isPeak).toBe(true);
    expect(result.hours[21]?.isPeak).toBe(true);
    expect(result.hours[10]?.isPeak).toBe(false);
  });

  it('handles midnight wraparound for the 3 busiest consecutive hours (23 -> 00 -> 01)', () => {
    const rows: RawHourlyStatRow[] = [];
    for (let d = 1; d <= 7; d += 1) {
      rows.push({ day: `2026-11-2${d}`, hour: 23, people_online: 30, voice_people: 10 });
      rows.push({ day: `2026-11-2${d}`, hour: 0, people_online: 28, voice_people: 9 });
      rows.push({ day: `2026-11-2${d}`, hour: 1, people_online: 26, voice_people: 8 });
    }

    const result = aggregateHourlyStats(rows, { timezone: 'Asia/Jakarta', updatedAt: UPDATED_AT });
    expect(result.ready).toBe(true);
    expect(result.busiestWindow?.startHour).toBe(23);
    expect(result.busiestWindow?.endHour).toBe(2);
    expect(result.hours[23]?.isPeak).toBe(true);
    expect(result.hours[0]?.isPeak).toBe(true);
    expect(result.hours[1]?.isPeak).toBe(true);
  });
});
