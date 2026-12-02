import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { ApiErrorSchema, StatusResponseSchema } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { STATUS_CACHE_CONTROL } from '../../apps/api/src/routes/status';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

function makeInviteJsonResponse(memberCount: number, onlineCount: number): Response {
  return new Response(
    JSON.stringify({
      code: 'HnkvEJ7T9c',
      approximate_member_count: memberCount,
      approximate_presence_count: onlineCount,
      guild: {
        id: '100000000000000001',
        name: 'Synthetic Community',
        description: 'Hangout server',
        icon: 'icon_hash_abc',
        banner: 'banner_hash_xyz',
        premium_subscription_count: 4,
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

describe('GET /api/status invite stats route (T-008 / A3)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns invite stats with humans excluding botCount, caches in D1, and sets Cache-Control', async () => {
    let now = 1_700_000_000;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe('https://discord.com/api/v10/invites/HnkvEJ7T9c?with_counts=true');
      return makeInviteJsonResponse(120, 35);
    });

    const app = createApp({ fetchFn: fetchMock, nowSeconds: () => now });
    const first = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });

    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe(STATUS_CACHE_CONTROL);
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    expect(first.headers.get('x-robots-tag')).toBe('noindex');

    const body = StatusResponseSchema.parse(await first.json());
    expect(body.counts).toEqual({
      members: 120,
      online: 35,
      humans: 120 - hubConfig.discord.botCount,
    });
    expect(body.guild).toMatchObject({
      id: '100000000000000001',
      name: 'Synthetic Community',
      description: 'Hangout server',
      boostCount: 4,
    });
    expect(body.stale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second request within 60 s TTL serves directly from D1 cache.
    now += 30;
    const second = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });
    expect(second.status).toBe(200);
    const cachedBody = StatusResponseSchema.parse(await second.json());
    expect(cachedBody.counts.humans).toBe(120 - hubConfig.discord.botCount);
    expect(cachedBody.stale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('serves stale cached status when Discord fails after TTL expiry', async () => {
    let now = 1_700_000_000;
    let shouldFail = false;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (shouldFail) {
        return new Response('upstream error', { status: 500 });
      }
      return makeInviteJsonResponse(90, 20);
    });

    const app = createApp({ fetchFn: fetchMock, nowSeconds: () => now });
    const warm = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });
    expect(warm.status).toBe(200);

    // Advance past 60 s TTL and simulate Discord outage.
    now += 120;
    shouldFail = true;
    const staleRes = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });
    expect(staleRes.status).toBe(200);
    const staleBody = StatusResponseSchema.parse(await staleRes.json());
    expect(staleBody.stale).toBe(true);
    expect(staleBody.counts.humans).toBe(90 - hubConfig.discord.botCount);
  });

  it('returns 503 UNAVAILABLE with Retry-After when Discord fails and no cache exists', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('down', { status: 503 }));
    const app = createApp({ fetchFn: fetchMock, nowSeconds: () => 1_700_000_000 });

    const res = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const body = ApiErrorSchema.parse(await res.json());
    expect(body.error.code).toBe('UNAVAILABLE');
  });

  it('does not register GET /api/status when modules.live is disabled', async () => {
    const disabledConfig = {
      ...hubConfig,
      modules: { ...hubConfig.modules, live: false },
    };
    const fetchMock = vi.fn<typeof fetch>();
    const app = createApp({ hubConfig: disabledConfig, fetchFn: fetchMock });

    const res = await app.fetch(new Request('https://example.com/api/status'), {
      DB: testEnv.DB,
    });
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    const body = ApiErrorSchema.parse(await res.json());
    expect(body.error.code).toBe('NOT_FOUND');
  });
});
