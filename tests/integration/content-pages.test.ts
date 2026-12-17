import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const CONFIGURED_PAGES_HUB = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    rules: '100000000000000778',
    welcome: '100000000000000779',
  },
  contentPages: {
    rules: { channelKey: 'rules' as const },
    welcome: { channelKey: 'welcome' as const },
    links: {
      channelId: '100000000000000780',
      title: { id: 'Tautan penting', en: 'Important links' },
    },
  },
};

const SYNTHETIC_PAGE_MESSAGES = [
  {
    id: '100000000000001001',
    content: 'Automated bot banner',
    timestamp: '2026-12-17T02:00:00.000Z',
    edited_timestamp: null,
    author: {
      id: '200000000000001001',
      username: 'Dyno',
      global_name: 'Dyno',
      avatar: null,
      bot: true,
    },
    attachments: [],
  },
  {
    id: '100000000000001002',
    content: 'Hidden bot without bot flag',
    timestamp: '2026-12-17T02:01:00.000Z',
    edited_timestamp: null,
    author: {
      id: '200000000000001002',
      username: 'Arcane',
      global_name: 'Arcane',
      avatar: null,
    },
    attachments: [],
  },
  {
    id: '100000000000001003',
    content:
      '**Aturan 1:** Saling menghormati <script>alert(1)</script> [xss](javascript:alert(1)) dan [Discord](https://discord.com)',
    timestamp: '2026-12-17T02:05:00.000Z',
    edited_timestamp: '2026-12-17T02:10:00.000Z',
    author: {
      id: '200000000000001003',
      username: 'pengurus',
      global_name: 'Pengurus Waluh',
      avatar: null,
    },
    attachments: [
      {
        id: '300000000000001001',
        url: 'https://cdn.discordapp.com/attachments/1/2/rules.png',
        filename: 'rules.png',
        content_type: 'image/png',
      },
      {
        id: '300000000000001002',
        url: 'https://evil.example.net/payload.svg',
        filename: 'payload.svg',
        content_type: 'image/svg+xml',
      },
    ],
  },
];

describe('GET /api/pages/:slug config-driven content pages route (T-022 / D2)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('fetches, filters hidden bots, sanitizes Discord markdown, caches 120s in D1, and sets Cache-Control', async () => {
    let now = 1_765_900_000;
    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SYNTHETIC_PAGE_MESSAGES), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const app = createApp({
      hubConfig: CONFIGURED_PAGES_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const first = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
      },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, max-age=30, s-maxage=120');

    const body1 = (await first.json()) as {
      slug: string;
      stale: boolean;
      items: Array<{
        id: string;
        authorName: string;
        editedAt: string | null;
        blocks: Array<{
          type: string;
          inlines: Array<{ type: string; text?: string; href?: string; label?: string }>;
        }>;
        attachments: Array<{ id: string; url: string; filename: string; isImage: boolean }>;
      }>;
    };
    expect(body1.slug).toBe('rules');
    expect(body1.stale).toBe(false);
    expect(body1.items).toHaveLength(1);
    expect(body1.items[0]?.authorName).toBe('Pengurus Waluh');
    expect(body1.items[0]?.editedAt).toBe('2026-12-17T02:10:00.000Z');
    expect(body1.items[0]?.attachments).toHaveLength(1);
    expect(body1.items[0]?.attachments[0]?.filename).toBe('rules.png');

    const inlines = body1.items[0]?.blocks.flatMap((b) => b.inlines) ?? [];
    expect(inlines.some((t) => t.type === 'bold' && t.text === 'Aturan 1:')).toBe(true);
    const links = inlines.filter((t) => t.type === 'link');
    expect(links).toHaveLength(1);
    expect(links[0]?.href).toBe('https://discord.com/');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(String(mockFetch.mock.calls[0]?.[0])).toContain('/channels/100000000000000778/messages');

    // Second request within 120s hits D1 cache without calling Discord again.
    now += 60;
    const second = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
      },
    );
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Custom channelId slug (`links`) fetches its configured channel.
    const customPage = await app.request(
      'https://barudakwaluh.example.com/api/pages/links',
      { headers: { 'CF-Connecting-IP': '198.51.100.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
      },
    );
    expect(customPage.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(String(mockFetch.mock.calls[1]?.[0])).toContain('/channels/100000000000000780/messages');
  });

  it('serves stale cached page within 24h when Discord fails after 120s TTL expiry', async () => {
    let now = 1_765_900_000;
    let shouldFail = false;
    const mockFetch = vi.fn<typeof fetch>(async () => {
      if (shouldFail) {
        return new Response('upstream error', { status: 502 });
      }
      return new Response(JSON.stringify(SYNTHETIC_PAGE_MESSAGES), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp({
      hubConfig: CONFIGURED_PAGES_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const warm = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.11' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
      },
    );
    expect(warm.status).toBe(200);

    now += 121;
    shouldFail = true;
    const staleRes = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.11' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
      },
    );
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { slug: string; stale: boolean; items: unknown[] };
    expect(staleBody.slug).toBe('rules');
    expect(staleBody.stale).toBe(true);
    expect(staleBody.items).toHaveLength(1);
  });

  it('returns 404 for unknown slugs, arbitrary channel IDs, and when modules.home is disabled', async () => {
    const appConfigured = createApp({ hubConfig: CONFIGURED_PAGES_HUB });
    const baseEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
    };

    const unknownSlug = await appConfigured.request(
      'https://barudakwaluh.example.com/api/pages/unknown-page',
      { headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      baseEnv,
    );
    expect(unknownSlug.status).toBe(404);

    // Arbitrary Discord channel snowflake must never be accepted.
    const rawChannelId = await appConfigured.request(
      'https://barudakwaluh.example.com/api/pages/100000000000000778',
      { headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      baseEnv,
    );
    expect(rawChannelId.status).toBe(404);

    // Missing bot token returns 503.
    const missingBot = await appConfigured.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
      },
    );
    expect(missingBot.status).toBe(503);

    // Disabling modules.home unmounts GET /api/pages/:slug completely (404).
    const appHomeDisabled = createApp({
      hubConfig: {
        ...CONFIGURED_PAGES_HUB,
        modules: { ...CONFIGURED_PAGES_HUB.modules, home: false },
      },
    });
    const disabledRes = await appHomeDisabled.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.12' } },
      baseEnv,
    );
    expect(disabledRes.status).toBe(404);
  });

  it('enforces 60/min/IP rate limiting and records rate_limit_hit security events', async () => {
    const now = 1_765_900_500;
    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SYNTHETIC_PAGE_MESSAGES), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const app = createApp({
      hubConfig: CONFIGURED_PAGES_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const baseEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_pages_test',
    };

    for (let i = 0; i < 60; i += 1) {
      const res = await app.request(
        'https://barudakwaluh.example.com/api/pages/rules',
        { headers: { 'CF-Connecting-IP': '198.51.100.50' } },
        baseEnv,
      );
      expect(res.status).toBe(200);
    }

    const blocked = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.50' } },
      baseEnv,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();

    // A different client IP is still allowed.
    const otherIp = await app.request(
      'https://barudakwaluh.example.com/api/pages/rules',
      { headers: { 'CF-Connecting-IP': '198.51.100.51' } },
      baseEnv,
    );
    expect(otherIp.status).toBe(200);

    const eventRow = await testEnv.DB.prepare(
      "SELECT kind FROM security_events WHERE kind = 'rate_limit_hit'",
    ).first<{ kind: string }>();
    expect(eventRow?.kind).toBe('rate_limit_hit');
  });
});
