import {
  HOURLY_STATS_WINDOW_DAYS,
  HourlyStatsResponseSchema,
  aggregateHourlyStats,
  computeRetentionCutoffDay,
  type HourlyStatsResponse,
  type HubConfig,
  type RawHourlyStatRow,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { AppError } from '../lib/errors';

/** Cache-Control header required by docs/DESIGN.md section 6.3 and docs/BARUDAK-WALUH.md section 5 (10 min). */
export const STATS_HOURS_CACHE_CONTROL = 'public, s-maxage=600';
const STATS_HOURS_CACHE_TTL_SECONDS = 600;

export interface FetchHourlyStatsOptions {
  config: HubConfig;
  db: D1Database | undefined;
  nowSeconds?: (() => number) | undefined;
}

/**
 * GET /api/stats/hours — returns 4-week rolling hourly activity averages and the 3 busiest
 * consecutive hours (TB-017 / BW-23). Requires at least 7 distinct days before `ready: true`.
 */
export async function fetchHourlyStats(
  options: FetchHourlyStatsOptions,
): Promise<HourlyStatsResponse> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Stats database is unavailable',
    });
  }

  const nowFn = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const db = options.db;
  const timezone = options.config.site.timezone;
  const cache = createD1Cache({ db, nowSeconds: nowFn });

  const cached = await cache.getOrFetch({
    key: `stats:hours:${timezone}`,
    ttlSeconds: STATS_HOURS_CACHE_TTL_SECONDS,
    schema: HourlyStatsResponseSchema,
    fetcher: async () => {
      const nowSec = nowFn();
      const cutoffDay = computeRetentionCutoffDay(nowSec, timezone, HOURLY_STATS_WINDOW_DAYS);
      const result = await db
        .prepare('SELECT day, hour, people_online, voice_people FROM hourly_stats WHERE day >= ?1')
        .bind(cutoffDay)
        .all<RawHourlyStatRow>();

      return aggregateHourlyStats(result.results, {
        timezone,
        updatedAt: new Date(nowSec * 1000).toISOString(),
      });
    },
  });

  return cached.data;
}
