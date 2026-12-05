import { getZonedClockParts } from './scheduler';
import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Maximum valid day for each calendar month (1-indexed via `month - 1`; Feb permits 29). */
export const MAX_DAYS_PER_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Validates a calendar day/month pair without ever accepting or storing a year (AGENTS.md §4). */
export function isValidBirthdayDayMonth(day: number, month: number): boolean {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return false;
  }
  const maxDay = MAX_DAYS_PER_MONTH[month - 1] ?? 0;
  return Number.isInteger(day) && day >= 1 && day <= maxDay;
}

/** Returns the current `{ day, month, isoDay }` in the configured IANA timezone. */
export function getZonedMonthDay(
  nowSeconds: number,
  timezone: string,
): { day: number; month: number; isoDay: string } {
  const { day: isoDay } = getZonedClockParts(nowSeconds, timezone);
  const parts = isoDay.split('-');
  const month = Number.parseInt(parts[1] ?? '1', 10);
  const day = Number.parseInt(parts[2] ?? '1', 10);
  return {
    day: Number.isInteger(day) ? day : 1,
    month: Number.isInteger(month) ? month : 1,
    isoDay,
  };
}

/**
 * Request body for `PUT /api/birthday`.
 * `.strict()` guarantees any client attempting to pass a `year` field is rejected (400).
 */
export const UpsertBirthdayRequestSchema = z
  .object({
    day: z.number().int().min(1).max(31),
    month: z.number().int().min(1).max(12),
    public: z.boolean(),
  })
  .strict()
  .refine((val) => isValidBirthdayDayMonth(val.day, val.month), {
    message: 'Invalid calendar day for the selected month',
  });

export type UpsertBirthdayRequest = z.infer<typeof UpsertBirthdayRequestSchema>;

export const MemberBirthdaySchema = z.object({
  day: z.number().int().min(1).max(31),
  month: z.number().int().min(1).max(12),
  public: z.boolean(),
});

export type MemberBirthday = z.infer<typeof MemberBirthdaySchema>;

export const MyBirthdayResponseSchema = z.object({
  birthday: MemberBirthdaySchema.nullable(),
});

export type MyBirthdayResponse = z.infer<typeof MyBirthdayResponseSchema>;

export const TodayBirthdayItemSchema = z.object({
  userId: z.string().regex(SNOWFLAKE_RE),
  day: z.number().int().min(1).max(31),
  month: z.number().int().min(1).max(12),
});

export type TodayBirthdayItem = z.infer<typeof TodayBirthdayItemSchema>;

export const TodayBirthdaysResponseSchema = z.object({
  date: z.object({
    day: z.number().int().min(1).max(31),
    month: z.number().int().min(1).max(12),
  }),
  birthdays: z.array(TodayBirthdayItemSchema),
});

export type TodayBirthdaysResponse = z.infer<typeof TodayBirthdaysResponseSchema>;
