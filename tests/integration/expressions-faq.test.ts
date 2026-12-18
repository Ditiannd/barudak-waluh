import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const FAQ_CHANNEL_ID = '158000000000000501';

const HUB_WITH_FAQ = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    faq: FAQ_CHANNEL_ID,
  },
};

const SYNTHETIC_EMOJIS = [
  { id: '158000000000000511', name: 'waluh_hi', animated: false, available: true },
  { id: '158000000000000512', name: 'waluh_spin', animated: true, available: true },
];

const SYNTHETIC_STICKERS = [
  {
    id: '158000000000000521',
    name: 'Waluh Santai',
    description: 'Stiker santai',
    format_type: 1,
    available: true,
  },
];

describe('T-054 GET /api/expressions and GET /api/forum-faq (D10 & D6)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('GET /api/expressions fetches via discordFetch, caches 10 min in D1, and serves stale on outage', async () => {
    let now = 1_765_000_000;
    let shouldFail = false;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      if (shouldFail) {
        return new Response('upstream error', { status: 502 });
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/guilds/${hubConfig.discord.guildId}/emojis`)) {
        return new Response(JSON.stringify(SYNTHETIC_EMOJIS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/guilds/${hubConfig.discord.guildId}/stickers`)) {
        return new Response(JSON.stringify(SYNTHETIC_STICKERS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const first = await app.request(
      'https://barudakwaluh.example.com/api/expressions',
      { headers: { 'cf-connecting-ip': '203.0.113.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_expressions',
      },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, s-maxage=600');
    const body1 = (await first.json()) as {
      emojis: Array<{ shortcode: string; imageUrl: string }>;
      stickers: Array<{ shortcode: string; imageUrl: string | null }>;
      stale: boolean;
    };
    expect(body1.stale).toBe(false);
    expect(body1.emojis).toHaveLength(2);
    expect(body1.emojis[0]?.shortcode).toBe(':waluh_hi:');
    expect(body1.stickers).toHaveLength(1);
    expect(body1.stickers[0]?.imageUrl).toBe(
      'https://cdn.discordapp.com/stickers/158000000000000521.png',
    );
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Within 600s TTL: served from D1 cache without calling Discord again.
    now += 300;
    const second = await app.request(
      'https://barudakwaluh.example.com/api/expressions',
      { headers: { 'cf-connecting-ip': '203.0.113.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_expressions',
      },
    );
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // After 600s TTL when Discord fails: served stale from D1 within 24 h window.
    now += 305;
    shouldFail = true;
    const staleRes = await app.request(
      'https://barudakwaluh.example.com/api/expressions',
      { headers: { 'cf-connecting-ip': '203.0.113.10' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_expressions',
      },
    );
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; emojis: unknown[] };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.emojis).toHaveLength(2);
  });

  it('GET /api/forum-faq returns an honest unconfigured state without calling Discord when channels.faq is unset', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const app = createApp({
      hubConfig,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => 1_765_000_000,
    });

    const res = await app.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      { headers: { 'cf-connecting-ip': '203.0.113.11' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_faq',
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=300');
    const body = (await res.json()) as {
      configured: boolean;
      threads: unknown[];
      availableTags: unknown[];
      stale: boolean;
    };
    expect(body.configured).toBe(false);
    expect(body.threads).toEqual([]);
    expect(body.availableTags).toEqual([]);
    expect(body.stale).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('GET /api/forum-faq fetches active + archived public threads, tags, and sanitized starter excerpts with 5-min D1 cache', async () => {
    let now = 1_765_001_000;
    let shouldFail = false;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      if (shouldFail) {
        return new Response('upstream error', { status: 503 });
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/guilds/${HUB_WITH_FAQ.discord.guildId}/threads/active`)) {
        return new Response(
          JSON.stringify({
            threads: [
              {
                id: '158000000000000601',
                parent_id: FAQ_CHANNEL_ID,
                type: 11,
                name: 'Cara pakai bot musik',
                applied_tags: ['158000000000000610'],
                message_count: 3,
                thread_metadata: {
                  archived: false,
                  create_timestamp: '2026-12-10T10:00:00.000Z',
                  archive_timestamp: '2026-12-11T10:00:00.000Z',
                },
              },
              {
                id: '158000000000000602',
                parent_id: FAQ_CHANNEL_ID,
                type: 12,
                name: 'Private thread must not leak',
                applied_tags: [],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/channels/${FAQ_CHANNEL_ID}/threads/archived/public`)) {
        return new Response(
          JSON.stringify({
            threads: [
              {
                id: '158000000000000603',
                parent_id: FAQ_CHANNEL_ID,
                type: 11,
                name: 'Panduan lapor bug',
                applied_tags: ['158000000000000611'],
                message_count: 1,
                thread_metadata: {
                  archived: true,
                  locked: true,
                  create_timestamp: '2026-11-15T10:00:00.000Z',
                  archive_timestamp: '2026-12-01T10:00:00.000Z',
                },
              },
            ],
            has_more: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/channels/${FAQ_CHANNEL_ID}`)) {
        return new Response(
          JSON.stringify({
            id: FAQ_CHANNEL_ID,
            available_tags: [
              { id: '158000000000000610', name: 'Musik' },
              { id: '158000000000000611', name: 'Bantuan' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/channels/158000000000000601/messages/158000000000000601')) {
        return new Response(
          JSON.stringify({
            id: '158000000000000601',
            content:
              'Gunakan `#music-request` <script>alert(1)</script> [klik](javascript:alert(1)).',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/channels/158000000000000603/messages/158000000000000603')) {
        return new Response(
          JSON.stringify({
            id: '158000000000000603',
            content: 'Laporkan kendala melalui kanal bug-report.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: HUB_WITH_FAQ,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const first = await app.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      { headers: { 'cf-connecting-ip': '203.0.113.12' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_faq',
      },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, s-maxage=300');

    const body = (await first.json()) as {
      configured: boolean;
      stale: boolean;
      threads: Array<{
        id: string;
        title: string;
        excerpt: string | null;
        tags: Array<{ name: string }>;
        archived: boolean;
      }>;
      availableTags: Array<{ name: string }>;
    };
    expect(body.configured).toBe(true);
    expect(body.stale).toBe(false);
    expect(body.threads).toHaveLength(2);
    expect(body.threads[0]?.id).toBe('158000000000000601');
    expect(body.threads[0]?.excerpt).not.toContain('<script>');
    expect(body.threads[0]?.excerpt).not.toContain('javascript:');
    expect(body.threads[0]?.tags).toEqual([{ id: '158000000000000610', name: 'Musik' }]);
    expect(body.threads[1]?.archived).toBe(true);
    const callsAfterFirst = mockFetch.mock.calls.length;
    expect(callsAfterFirst).toBe(5);

    // Within 300s TTL: cache hit, zero extra Discord fetches.
    now += 150;
    const second = await app.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      { headers: { 'cf-connecting-ip': '203.0.113.12' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_faq',
      },
    );
    expect(second.status).toBe(200);
    expect(mockFetch.mock.calls.length).toBe(callsAfterFirst);

    // After 300s TTL when Discord fails: serves stale cache cleanly.
    now += 200;
    shouldFail = true;
    const staleRes = await app.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      { headers: { 'cf-connecting-ip': '203.0.113.12' } },
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
        DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_faq',
      },
    );
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; threads: unknown[] };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.threads).toHaveLength(2);
  });

  it('enforces 60/min/IP rate limits and module gating (404 when both community and home are disabled)', async () => {
    const disabledHub = {
      ...hubConfig,
      modules: {
        ...hubConfig.modules,
        home: false,
        community: false,
      },
    };
    const disabledApp = createApp({ hubConfig: disabledHub });

    const disabledExpr = await disabledApp.request(
      'https://barudakwaluh.example.com/api/expressions',
      undefined,
      { ENVIRONMENT: 'local', DB: testEnv.DB },
    );
    expect(disabledExpr.status).toBe(404);

    const disabledFaq = await disabledApp.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      undefined,
      { ENVIRONMENT: 'local', DB: testEnv.DB },
    );
    expect(disabledFaq.status).toBe(404);

    // Rate-limit check on /api/forum-faq (60/min/IP).
    const now = 1_765_002_000;
    const app = createApp({
      hubConfig,
      nowSeconds: () => now,
    });
    for (let i = 0; i < 60; i += 1) {
      const ok = await app.request(
        'https://barudakwaluh.example.com/api/forum-faq',
        { headers: { 'cf-connecting-ip': '203.0.113.99' } },
        { ENVIRONMENT: 'local', DB: testEnv.DB },
      );
      expect(ok.status).toBe(200);
    }

    const blocked = await app.request(
      'https://barudakwaluh.example.com/api/forum-faq',
      { headers: { 'cf-connecting-ip': '203.0.113.99' } },
      { ENVIRONMENT: 'local', DB: testEnv.DB },
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
