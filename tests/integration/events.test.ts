import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const SYNTHETIC_EVENTS_RESPONSE = [
  {
    id: '100000000000000501',
    name: 'Mabar Malam Minggu',
    description: 'Nongkrong dan mabar bareng di voice.',
    scheduled_start_time: '2026-12-06T13:00:00.000Z',
    status: 1,
    entity_metadata: { location: 'Voice WALUH' },
    user_count: 4,
  },
];

describe('GET /api/events scheduled events route (TB-003 / D8)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('fetches guild scheduled events via bot auth, caches in D1 for 300s, and sets Cache-Control', async () => {
    let now = 1_764_770_000;
    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SYNTHETIC_EVENTS_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const app = createApp({ fetchFn: mockFetch, sleepFn: async () => {}, nowSeconds: () => now });

    const first = await app.request('https://barudakwaluh.example.com/api/events', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_events_test',
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, s-maxage=300');
    const body1 = (await first.json()) as {
      events: Array<{ id: string; name: string; status: string }>;
      stale: boolean;
    };
    expect(body1.stale).toBe(false);
    expect(body1.events).toHaveLength(1);
    expect(body1.events[0]?.name).toBe('Mabar Malam Minggu');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second request within 300s hits D1 cache without calling Discord again.
    now += 60;
    const second = await app.request('https://barudakwaluh.example.com/api/events', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_events_test',
    });
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('serves stale cached events when Discord fails after TTL expiry, and 503 when unconfigured', async () => {
    let now = 1_764_770_000;
    let shouldFail = false;
    const mockFetch = vi.fn<typeof fetch>(async () => {
      if (shouldFail) {
        return new Response('upstream error', { status: 502 });
      }
      return new Response(JSON.stringify(SYNTHETIC_EVENTS_RESPONSE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const app = createApp({ fetchFn: mockFetch, sleepFn: async () => {}, nowSeconds: () => now });

    const unconfigured = await app.request(
      'https://barudakwaluh.example.com/api/events',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
      },
    );
    expect(unconfigured.status).toBe(503);

    const warm = await app.request('https://barudakwaluh.example.com/api/events', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_events_test',
    });
    expect(warm.status).toBe(200);

    // Expire 300s TTL and fail upstream -> serves stale cache.
    now += 400;
    shouldFail = true;
    const staleRes = await app.request('https://barudakwaluh.example.com/api/events', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_events_test',
    });
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; events: unknown[] };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.events).toHaveLength(1);
  });
});
