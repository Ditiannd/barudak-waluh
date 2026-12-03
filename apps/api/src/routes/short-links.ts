import {
  formatLinkClickDay,
  parseShortLinkSource,
  type HubConfig,
  type LinkClickSourceTotal,
} from '@barudak-waluh/shared';
import { AppError } from '../lib/errors';
import { createLogger } from '../lib/logger';

export interface HandleShortLinkOptions {
  rawSource?: string | undefined;
  config: HubConfig;
  db?: D1Database | undefined;
  nowSeconds?: (() => number) | undefined;
  requestId?: string | undefined;
}

/**
 * Atomically increments the aggregate daily click counter for a short-link source.
 * Stores only (source, day, count); never stores IP addresses or personal data (BW-28, R9).
 */
export async function recordShortLinkClick(
  db: D1Database,
  source: string,
  day: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO link_clicks (source, day, count)
       VALUES (?1, ?2, 1)
       ON CONFLICT (source, day) DO UPDATE SET count = count + 1`,
    )
    .bind(source, day)
    .run();
}

/**
 * Returns aggregate click totals grouped by source for Owner analytics (`GET /api/owner/links`).
 */
export async function getShortLinkTotals(db: D1Database): Promise<LinkClickSourceTotal[]> {
  const result = await db
    .prepare(
      `SELECT source, SUM(count) AS total
       FROM link_clicks
       GROUP BY source
       ORDER BY total DESC, source ASC`,
    )
    .all<{ source: string; total: number }>();

  return (result.results ?? []).map((row) => ({
    source: row.source,
    total: Number(row.total ?? 0),
  }));
}

/**
 * Validates the optional `:source` slug, increments the daily aggregate counter in D1,
 * and returns a 302 redirect to the configured Discord invite URL.
 */
export async function handleShortLinkRedirect(options: HandleShortLinkOptions): Promise<Response> {
  const source = parseShortLinkSource(options.rawSource);
  if (source === null) {
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid invite link source',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const day = formatLinkClickDay(now, options.config.site.timezone);

  if (options.db) {
    try {
      await recordShortLinkClick(options.db, source, day);
    } catch (error) {
      const logger = createLogger({ requestId: options.requestId });
      logger.warn('short_link_click_write_failed', {
        source,
        day,
        reason: error instanceof Error ? error.message : 'unknown_error',
      });
    }
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: options.config.discord.inviteUrl,
      'Cache-Control': 'no-store',
    },
  });
}
