import { describe, expect, it } from 'vitest';
import {
  UpsertBirthdayRequestSchema,
  getZonedMonthDay,
  isValidBirthdayDayMonth,
} from '@barudak-waluh/shared';

describe('Birthdays shared helpers (TB-025 / BW-25)', () => {
  it('validates calendar day/month pairs (allowing Feb 29, rejecting Feb 30 and Apr 31)', () => {
    expect(isValidBirthdayDayMonth(29, 2)).toBe(true);
    expect(isValidBirthdayDayMonth(31, 1)).toBe(true);
    expect(isValidBirthdayDayMonth(30, 4)).toBe(true);
    expect(isValidBirthdayDayMonth(30, 2)).toBe(false);
    expect(isValidBirthdayDayMonth(31, 4)).toBe(false);
    expect(isValidBirthdayDayMonth(0, 5)).toBe(false);
    expect(isValidBirthdayDayMonth(10, 13)).toBe(false);
  });

  it('rejects any birth year field in UpsertBirthdayRequestSchema (strict schema)', () => {
    const valid = UpsertBirthdayRequestSchema.safeParse({ day: 17, month: 8, public: true });
    expect(valid.success).toBe(true);

    const withYear = UpsertBirthdayRequestSchema.safeParse({
      day: 17,
      month: 8,
      year: 2001,
      public: true,
    });
    expect(withYear.success).toBe(false);

    const invalidDate = UpsertBirthdayRequestSchema.safeParse({ day: 30, month: 2, public: false });
    expect(invalidDate.success).toBe(false);
  });

  it('resolves month and day accurately in Asia/Jakarta timezone', () => {
    // 2026-12-04 17:00 UTC === 2026-12-05 00:00 Asia/Jakarta
    const midnightJakarta = Math.floor(Date.parse('2026-12-04T17:00:00Z') / 1000);
    expect(getZonedMonthDay(midnightJakarta, 'Asia/Jakarta')).toEqual({
      day: 5,
      month: 12,
      isoDay: '2026-12-05',
    });
  });
});
