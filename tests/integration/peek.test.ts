import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const BASE_NOW = 1_764_820_000;

const PEEK_ENABLED_CONFIG = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    peek: '100000000000000888',
  },
  modules: {
    ...hubConfig.modules,
    peek: true,
  },
};

function makeSyntheticMessages(nowSeconds: number) {
  return [
    {
      id: '100000000000002001',
      content: 'SECRET_NON_OPT_IN_TEXT should never appear in JSON',
      timestamp: new Date((nowSeconds - 120) * 1000).toISOString(),
      edited_timestamp: null,
      author: {
        id: '200000000000002001',
        username: 'private_member',
        global_name: 'Private Member',
        avatar: 'abcd1234',
      },
      attachments: [],
    },
    {
      id: '100000000000002002',
      content: 'Ada yang mau mabar malam ini? https://example.com @everyone',
      timestamp: new Date((nowSeconds - 180) * 1000).toISOString(),
      edited_timestamp: null,
      author: {
        id: '200000000000002002',
        username: 'opted_member',
        global_name: 'Opted Member',
        avatar: null,
      },
      attachments: [],
    },
  ];
}

describe('GET /api/peek Intip obrolan route (TB-005 / BW-05)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 when modules.peek is disabled', async () => {
    const app = createApp({
      hubConfig: { ...hubConfig, modules: { ...hubConfig.modules, peek: false } },
    });
    const res = await app.request('https://barudakwaluh.example.com/api/peek', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
    });
    expect(res.status).toBe(404);
  });

  it('returns blurred bubbles with zero message text when no member has peek_messages consent', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(makeSyntheticMessages(now)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const app = createApp({
      hubConfig: PEEK_ENABLED_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const res = await app.request('https://barudakwaluh.example.com/api/peek', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=30');

    const rawText = await res.text();
    expect(rawText).not.toContain('SECRET_NON_OPT_IN_TEXT');
    expect(rawText).not.toContain('Ada yang mau mabar');
    expect(rawText).not.toContain('Private Member');
    expect(rawText).not.toContain('Opted Member');

    const parsed = JSON.parse(rawText) as {
      bubbles: Array<{ kind: string }>;
      recentCount10m: number;
      stale: boolean;
    };
    expect(parsed.stale).toBe(false);
    expect(parsed.recentCount10m).toBe(2);
    expect(parsed.bubbles).toHaveLength(2);
    expect(parsed.bubbles.every((b) => b.kind === 'blurred')).toBe(true);
  });

  it('reveals only peek_messages opted-in members, caches 30s in D1, and serves stale on upstream error', async () => {
    let now = BASE_NOW;
    let shouldFail = false;
    await testEnv.DB.prepare(
      "INSERT INTO consents (user_id, scope, granted_at) VALUES ('200000000000002002', 'peek_messages', ?)",
    )
      .bind(now - 600)
      .run();

    const mockFetch = vi.fn<typeof fetch>(async () => {
      if (shouldFail) {
        return new Response('upstream error', { status: 502 });
      }
      return new Response(JSON.stringify(makeSyntheticMessages(now)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp({
      hubConfig: PEEK_ENABLED_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const first = await app.request('https://barudakwaluh.example.com/api/peek', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
    });
    expect(first.status).toBe(200);
    const body1 = (await first.json()) as {
      bubbles: Array<{ kind: string; authorName?: string; text?: string }>;
      stale: boolean;
    };
    expect(body1.stale).toBe(false);
    expect(body1.bubbles).toHaveLength(2);
    // Older message (180s ago) is from opted-in member -> readable with link & mention stripped.
    expect(body1.bubbles[0]?.kind).toBe('readable');
    expect(body1.bubbles[0]?.authorName).toBe('Opted Member');
    expect(body1.bubbles[0]?.text).toBe('Ada yang mau mabar malam ini?');
    // Newer message (120s ago) is from non-opted-in member -> blurred.
    expect(body1.bubbles[1]?.kind).toBe('blurred');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second request within 30s hits D1 cache.
    now += 15;
    const second = await app.request('https://barudakwaluh.example.com/api/peek', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
    });
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // After 30s TTL expiry with upstream failure -> serves stale cache.
    now += 31;
    shouldFail = true;
    const staleRes = await app.request('https://barudakwaluh.example.com/api/peek', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
    });
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; bubbles: unknown[] };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.bubbles).toHaveLength(2);
  });

  it('returns 503 when peek channel or bot token is unconfigured', async () => {
    const appNoToken = createApp({ hubConfig: PEEK_ENABLED_CONFIG });
    const missingToken = await appNoToken.request(
      'https://barudakwaluh.example.com/api/peek',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
      },
    );
    expect(missingToken.status).toBe(503);

    const appNoChannel = createApp({
      hubConfig: {
        ...hubConfig,
        modules: { ...hubConfig.modules, peek: true },
      },
    });
    const missingChannel = await appNoChannel.request(
      'https://barudakwaluh.example.com/api/peek',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_peek_test',
      },
    );
    expect(missingChannel.status).toBe(503);
  });
});
