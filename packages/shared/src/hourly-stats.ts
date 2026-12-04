import { z } from './zod-setup';

/** Minimum distinct days required before rendering the Jam ramai chart (docs/BARUDAK-WALUH.md §7). */
export const HOURLY_STATS_MIN_DAYS = 7;
/** Rolling aggregation window (4 weeks = 28 days). */
export const HOURLY_STATS_WINDOW_DAYS = 28;
/** Consecutive hours highlighted as the busiest window. */
export const HOURLY_STATS_PEAK_SPAN = 3;

export const HourlyStatPointSchema = z.object({
  hour: z.number().int().min(0).max(23),
  avgOnline: z.number().nonnegative(),
  avgVoice: z.number().nonnegative(),
  /** Quantized bar height bucket 0..10 for zero-inline-style CSS rendering. */
  heightLevel: z.number().int().min(0).max(10),
  isPeak: z.boolean(),
});

export type HourlyStatPoint = z.infer<typeof HourlyStatPointSchema>;

export const BusiestWindowSchema = z.object({
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(0).max(23),
  avgOnline: z.number().nonnegative(),
});

export type BusiestWindow = z.infer<typeof BusiestWindowSchema>;

export const HourlyStatsResponseSchema = z.object({
  ready: z.boolean(),
  daysCollected: z.number().int().min(0),
  minDaysRequired: z.number().int().min(1),
  timezone: z.string().min(1),
  hours: z.array(HourlyStatPointSchema),
  busiestWindow: BusiestWindowSchema.nullable(),
  updatedAt: z.string().datetime(),
});

export type HourlyStatsResponse = z.infer<typeof HourlyStatsResponseSchema>;

export interface RawHourlyStatRow {
  day: string;
  hour: number;
  people_online: number;
  voice_people: number;
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Aggregates raw `hourly_stats` rows from the last 4 weeks into a 24-hour profile
 * and identifies the 3 busiest consecutive hours (TB-017 / BW-23).
 * Returns `ready: false` with an empty chart until at least 7 distinct days exist.
 */
export function aggregateHourlyStats(
  rows: readonly RawHourlyStatRow[],
  options: { timezone: string; updatedAt: string },
): HourlyStatsResponse {
  const distinctDays = new Set<string>();
  const sumsOnline = new Array<number>(24).fill(0);
  const sumsVoice = new Array<number>(24).fill(0);
  const counts = new Array<number>(24).fill(0);

  for (const row of rows) {
    if (
      typeof row.day !== 'string' ||
      row.day.length === 0 ||
      !Number.isInteger(row.hour) ||
      row.hour < 0 ||
      row.hour > 23
    ) {
      continue;
    }
    distinctDays.add(row.day);
    sumsOnline[row.hour] =
      (sumsOnline[row.hour] ?? 0) + Math.max(0, Number(row.people_online) || 0);
    sumsVoice[row.hour] = (sumsVoice[row.hour] ?? 0) + Math.max(0, Number(row.voice_people) || 0);
    counts[row.hour] = (counts[row.hour] ?? 0) + 1;
  }

  const daysCollected = distinctDays.size;
  if (daysCollected < HOURLY_STATS_MIN_DAYS) {
    return HourlyStatsResponseSchema.parse({
      ready: false,
      daysCollected,
      minDaysRequired: HOURLY_STATS_MIN_DAYS,
      timezone: options.timezone,
      hours: [],
      busiestWindow: null,
      updatedAt: options.updatedAt,
    });
  }

  const avgOnlineByHour = new Array<number>(24).fill(0);
  const avgVoiceByHour = new Array<number>(24).fill(0);
  let maxOnline = 0;

  for (let h = 0; h < 24; h += 1) {
    const c = counts[h] ?? 0;
    const avgO = c > 0 ? roundOneDecimal((sumsOnline[h] ?? 0) / c) : 0;
    const avgV = c > 0 ? roundOneDecimal((sumsVoice[h] ?? 0) / c) : 0;
    avgOnlineByHour[h] = avgO;
    avgVoiceByHour[h] = avgV;
    if (avgO > maxOnline) {
      maxOnline = avgO;
    }
  }

  // Find the 3 consecutive hours (wrapping 23 -> 0) with the highest average online total.
  let bestStart = 0;
  let bestSum = -1;
  for (let start = 0; start < 24; start += 1) {
    let windowSum = 0;
    for (let offset = 0; offset < HOURLY_STATS_PEAK_SPAN; offset += 1) {
      windowSum += avgOnlineByHour[(start + offset) % 24] ?? 0;
    }
    if (windowSum > bestSum) {
      bestSum = windowSum;
      bestStart = start;
    }
  }

  const peakHours = new Set<number>();
  for (let offset = 0; offset < HOURLY_STATS_PEAK_SPAN; offset += 1) {
    peakHours.add((bestStart + offset) % 24);
  }

  const hours: HourlyStatPoint[] = [];
  for (let h = 0; h < 24; h += 1) {
    const avgO = avgOnlineByHour[h] ?? 0;
    const heightLevel =
      maxOnline > 0 ? Math.max(1, Math.min(10, Math.round((avgO / maxOnline) * 10))) : 0;
    hours.push({
      hour: h,
      avgOnline: avgO,
      avgVoice: avgVoiceByHour[h] ?? 0,
      heightLevel: avgO === 0 ? 0 : heightLevel,
      isPeak: maxOnline > 0 && peakHours.has(h),
    });
  }

  const busiestWindow: BusiestWindow | null =
    maxOnline > 0
      ? {
          startHour: bestStart,
          endHour: (bestStart + HOURLY_STATS_PEAK_SPAN) % 24,
          avgOnline: roundOneDecimal(bestSum / HOURLY_STATS_PEAK_SPAN),
        }
      : null;

  return HourlyStatsResponseSchema.parse({
    ready: true,
    daysCollected,
    minDaysRequired: HOURLY_STATS_MIN_DAYS,
    timezone: options.timezone,
    hours,
    busiestWindow,
    updatedAt: options.updatedAt,
  });
}
