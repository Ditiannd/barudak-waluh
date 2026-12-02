import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { z } from '@barudak-waluh/shared';
import {
  CacheUnavailableError,
  createD1Cache,
  purgeExpiredCache,
} from '../../apps/api/src/cache/d1-cache';
import { DiscordApiError, discordFetch } from '../../apps/api/src/discord/client';

const InviteStatsSchema = z.object({
  code: z.string(),
  memberCount: z.number().int().nonnegative(),
});

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

describe('shared D1 cache, migrations, single-flight, and stale fallback (T-005)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('caches fresh reads in D1 and avoids extra upstream calls while within TTL', async () => {
    let now = 1_700_000_000;
    const cache = createD1Cache({ db: testEnv.DB, nowSeconds: () => now });
    const fetcher = vi.fn(async () => ({ code: 'HnkvEJ7T9c', memberCount: 42 }));

    const first = await cache.getOrFetch({
      key: 'invite:HnkvEJ7T9c',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher,
    });
    expect(first).toMatchObject({
      data: { code: 'HnkvEJ7T9c', memberCount: 42 },
      stale: false,
      source: 'upstream',
    });

    now += 30;
    const second = await cache.getOrFetch({
      key: 'invite:HnkvEJ7T9c',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher,
    });
    expect(second).toMatchObject({
      data: { code: 'HnkvEJ7T9c', memberCount: 42 },
      stale: false,
      source: 'cache',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent requests for the same key (single-flight)', async () => {
    const cache = createD1Cache({ db: testEnv.DB, nowSeconds: () => 1_700_000_000 });
    let resolveFetch: ((value: { code: string; memberCount: number }) => void) | undefined;

    const fetcher = vi.fn(
      () =>
        new Promise<{ code: string; memberCount: number }>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = cache.getOrFetch({
      key: 'status:guild',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher,
    });
    const p2 = cache.getOrFetch({
      key: 'status:guild',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher,
    });

    // Allow both callers to check D1 and attach to the single-flight promise.
    await new Promise((resolve) => setTimeout(resolve, 20));
    resolveFetch?.({ code: 'HnkvEJ7T9c', memberCount: 19 });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(r1.data).toEqual({ code: 'HnkvEJ7T9c', memberCount: 19 });
    expect(r2.data).toEqual({ code: 'HnkvEJ7T9c', memberCount: 19 });
  });

  it('serves stale data up to 24h on upstream failure and throws 503 past 24h or empty cache', async () => {
    let now = 1_700_000_000;
    const cache = createD1Cache({ db: testEnv.DB, nowSeconds: () => now });

    await cache.getOrFetch({
      key: 'status:stale-test',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher: async () => ({ code: 'HnkvEJ7T9c', memberCount: 17 }),
    });

    // Expired (120s > 60s) but within 24h (86400s): upstream 429 -> serve stale.
    now += 120;
    const staleResult = await cache.getOrFetch({
      key: 'status:stale-test',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher: async () => {
        throw new DiscordApiError({
          message: 'Rate limited',
          status: 429,
          code: 'RATE_LIMITED',
          retryAfter: 15,
        });
      },
    });
    expect(staleResult).toMatchObject({
      data: { code: 'HnkvEJ7T9c', memberCount: 17 },
      stale: true,
      source: 'stale',
    });

    // Older than 24h: must throw CacheUnavailableError (503) with retryAfter.
    now += 86_500;
    await expect(
      cache.getOrFetch({
        key: 'status:stale-test',
        ttlSeconds: 60,
        schema: InviteStatsSchema,
        fetcher: async () => {
          throw new DiscordApiError({
            message: 'Rate limited',
            status: 429,
            code: 'RATE_LIMITED',
            retryAfter: 25,
          });
        },
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'UNAVAILABLE',
      retryAfter: 25,
    });

    // Empty cache + upstream failure -> CacheUnavailableError (503).
    await expect(
      cache.getOrFetch({
        key: 'status:missing',
        ttlSeconds: 60,
        schema: InviteStatsSchema,
        fetcher: async () => {
          throw new Error('upstream down');
        },
      }),
    ).rejects.toBeInstanceOf(CacheUnavailableError);
  });

  it('integrates discordFetch 429 retry with shared D1 cache and purges entries older than 24h', async () => {
    let now = 1_700_000_000;
    const cache = createD1Cache({ db: testEnv.DB, nowSeconds: () => now });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ retry_after: 0.05, global: false }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0.05' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'HnkvEJ7T9c', memberCount: 25 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const fetched = await cache.getOrFetch({
      key: 'invite:combo',
      ttlSeconds: 60,
      schema: InviteStatsSchema,
      fetcher: async () => {
        const res = await discordFetch({
          path: '/invites/HnkvEJ7T9c?with_counts=true',
          auth: 'none',
          schema: InviteStatsSchema,
          fetchFn: fetchMock,
          sleepFn: async () => {},
          randomFn: () => 0,
        });
        return res.data;
      },
    });
    expect(fetched.data).toEqual({ code: 'HnkvEJ7T9c', memberCount: 25 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    now += 86_401;
    const deleted = await purgeExpiredCache(testEnv.DB, now);
    expect(deleted).toBe(1);
  });
});
