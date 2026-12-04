import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const CONFIGURED_FEED_HUB = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    announcements: '100000000000000777',
    rules: '100000000000000778',
    welcome: '100000000000000779',
  },
};

const SYNTHETIC_FEED_MESSAGES = [
  {
    id: '100000000000000901',
    content: 'Hidden bot announcement',
    timestamp: '2026-12-04T02:00:00.000Z',
    edited_timestamp: null,
    author: {
      id: '200000000000000901',
      username: 'ProBot',
      global_name: 'ProBot',
      avatar: null,
      bot: true,
    },
    attachments: [],
  },
  {
    id: '100000000000000902',
    content: '**Mabar Jumat** <script>alert(1)</script> [link](javascript:alert(1))',
    timestamp: '2026-12-04T02:05:00.000Z',
    edited_timestamp: null,
    author: {
      id: '200000000000000902',
      username: 'pengurus',
      global_name: 'Pengurus Waluh',
      avatar: null,
    },
    attachments: [],
  },
];

describe('GET /api/feed/:key cached announcements feed route (T-009 / D1)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('fetches, sanitizes, strips bots, caches for 120s in D1, and sets Cache-Control', async () => {
    let now = 1_764_800_000;
    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SYNTHETIC_FEED_MESSAGES), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const app = createApp({
      hubConfig: CONFIGURED_FEED_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const first = await app.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, max-age=30, s-maxage=120');

    const body1 = (await first.json()) as {
      key: string;
      stale: boolean;
      items: Array<{
        id: string;
        authorName: string;
        blocks: Array<{
          type: string;
          inlines: Array<{ type: string; text?: string; href?: string }>;
        }>;
      }>;
    };
    expect(body1.key).toBe('announcements');
    expect(body1.stale).toBe(false);
    expect(body1.items).toHaveLength(1);
    expect(body1.items[0]?.authorName).toBe('Pengurus Waluh');
    const inlines = body1.items[0]?.blocks.flatMap((b) => b.inlines) ?? [];
    expect(inlines.some((t) => t.type === 'bold' && t.text === 'Mabar Jumat')).toBe(true);
    expect(inlines.some((t) => t.type === 'link')).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second request within 120s hits D1 cache without calling Discord again.
    now += 60;
    const second = await app.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('serves stale cached feed when Discord fails after 120s TTL expiry', async () => {
    let now = 1_764_800_000;
    let shouldFail = false;
    const mockFetch = vi.fn<typeof fetch>(async () => {
      if (shouldFail) {
        return new Response('upstream error', { status: 502 });
      }
      return new Response(JSON.stringify(SYNTHETIC_FEED_MESSAGES), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const app = createApp({
      hubConfig: CONFIGURED_FEED_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const warm = await app.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(warm.status).toBe(200);

    now += 121;
    shouldFail = true;
    const staleRes = await app.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; items: unknown[] };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.items).toHaveLength(1);
  });

  it('returns 404 on unknown feed key and 503 when channel or bot token is unconfigured', async () => {
    const appConfigured = createApp({ hubConfig: CONFIGURED_FEED_HUB });
    const notFound = await appConfigured.request(
      'https://barudakwaluh.example.com/api/feed/unknown',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(notFound.status).toBe(404);

    const missingBot = await appConfigured.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
      },
    );
    expect(missingBot.status).toBe(503);

    const appDefault = createApp();
    const unconfiguredChannel = await appDefault.request(
      'https://barudakwaluh.example.com/api/feed/announcements',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_feed_test',
      },
    );
    expect(unconfiguredChannel.status).toBe(503);
  });
});
