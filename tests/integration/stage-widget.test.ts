import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import {
  DISCORD_PERMISSION_VIEW_CHANNEL,
  DISCORD_STAGE_CHANNEL_TYPE,
  DISCORD_WIDGET_STYLES,
} from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const PUBLIC_STAGE_CHANNEL_ID = '100000000000000801';
const PRIVATE_STAGE_CHANNEL_ID = '100000000000000802';
const STAGE_INSTANCE_ID = '100000000000000810';

const SYNTHETIC_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeEnv(extra: Record<string, unknown> = {}) {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_stage_widget_tests',
    SESSION_PEPPER: 'synthetic_pepper_at_least_32_bytes_long_for_tests',
    ...extra,
  };
}

describe('GET /api/stage live stage badge route (T-059 / D9)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('checks public stage channels via discordFetch, caches 60s in D1, and serves stale on failure', async () => {
    let now = 1_765_000_000;
    let shouldFail = false;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (shouldFail) {
        return new Response('upstream failure', { status: 502 });
      }
      if (url.endsWith(`/guilds/${hubConfig.discord.guildId}/channels`)) {
        return new Response(
          JSON.stringify([
            {
              id: PRIVATE_STAGE_CHANNEL_ID,
              type: DISCORD_STAGE_CHANNEL_TYPE,
              position: 0,
              permission_overwrites: [
                {
                  id: hubConfig.discord.guildId,
                  type: 0,
                  deny: String(DISCORD_PERMISSION_VIEW_CHANNEL),
                },
              ],
            },
            {
              id: PUBLIC_STAGE_CHANNEL_ID,
              type: DISCORD_STAGE_CHANNEL_TYPE,
              position: 1,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/stage-instances/${PUBLIC_STAGE_CHANNEL_ID}`)) {
        return new Response(
          JSON.stringify({
            id: STAGE_INSTANCE_ID,
            guild_id: hubConfig.discord.guildId,
            channel_id: PUBLIC_STAGE_CHANNEL_ID,
            topic: 'Ngobrol Malam Barudak',
            privacy_level: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected Discord URL fetched: ${url}`);
    });

    const app = createApp({ fetchFn: mockFetch, sleepFn: async () => {}, nowSeconds: () => now });

    const first = await app.request(
      'https://barudakwaluh.example.com/api/stage',
      { headers: { 'cf-connecting-ip': '198.51.100.10' } },
      makeEnv(),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('public, s-maxage=60');
    const body1 = (await first.json()) as {
      active: boolean;
      topic: string | null;
      channelId: string | null;
      stale: boolean;
    };
    expect(body1.active).toBe(true);
    expect(body1.topic).toBe('Ngobrol Malam Barudak');
    expect(body1.channelId).toBe(PUBLIC_STAGE_CHANNEL_ID);
    expect(body1.stale).toBe(false);
    // Called channels + public stage channel only (private stage channel was never queried).
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Second request within 60 s hits D1 cache without calling Discord again.
    now += 30;
    const second = await app.request(
      'https://barudakwaluh.example.com/api/stage',
      { headers: { 'cf-connecting-ip': '198.51.100.10' } },
      makeEnv(),
    );
    expect(second.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // After 60 s TTL expires and Discord fails, serve stale D1 entry.
    now += 90;
    shouldFail = true;
    const staleRes = await app.request(
      'https://barudakwaluh.example.com/api/stage',
      { headers: { 'cf-connecting-ip': '198.51.100.10' } },
      makeEnv(),
    );
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as {
      active: boolean;
      topic: string | null;
      stale: boolean;
    };
    expect(staleBody.active).toBe(true);
    expect(staleBody.topic).toBe('Ngobrol Malam Barudak');
    expect(staleBody.stale).toBe(true);
  });

  it('returns active: false when no public stage is live or only private stages exist', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/guilds/${hubConfig.discord.guildId}/channels`)) {
        return new Response(
          JSON.stringify([
            {
              id: PRIVATE_STAGE_CHANNEL_ID,
              type: DISCORD_STAGE_CHANNEL_TYPE,
              position: 0,
              permission_overwrites: [
                {
                  id: hubConfig.discord.guildId,
                  type: 0,
                  deny: String(DISCORD_PERMISSION_VIEW_CHANNEL),
                },
              ],
            },
            {
              id: PUBLIC_STAGE_CHANNEL_ID,
              type: DISCORD_STAGE_CHANNEL_TYPE,
              position: 1,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/stage-instances/${PUBLIC_STAGE_CHANNEL_ID}`)) {
        return new Response(JSON.stringify({ message: 'Unknown Stage Instance' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Private stage channel must never be queried: ${url}`);
    });

    const app = createApp({ fetchFn: mockFetch, sleepFn: async () => {} });
    const res = await app.request(
      'https://barudakwaluh.example.com/api/stage',
      { headers: { 'cf-connecting-ip': '198.51.100.11' } },
      makeEnv(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      active: boolean;
      topic: string | null;
      channelId: string | null;
      stale: boolean;
    };
    expect(body.active).toBe(false);
    expect(body.topic).toBeNull();
    expect(body.channelId).toBeNull();
    expect(body.stale).toBe(false);
  });

  it('respects modules.live flag and enforces 60/min/IP rate limit', async () => {
    const disabledApp = createApp({
      hubConfig: {
        ...hubConfig,
        modules: { ...hubConfig.modules, live: false },
      },
    });
    const disabledRes = await disabledApp.request(
      'https://barudakwaluh.example.com/api/stage',
      undefined,
      makeEnv(),
    );
    expect(disabledRes.status).toBe(404);

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const app = createApp({ fetchFn: mockFetch, nowSeconds: () => 1_765_000_000 });
    for (let i = 0; i < 60; i += 1) {
      const okRes = await app.request(
        'https://barudakwaluh.example.com/api/stage',
        { headers: { 'cf-connecting-ip': '198.51.100.12' } },
        makeEnv(),
      );
      expect(okRes.status).toBe(200);
    }
    const limitedRes = await app.request(
      'https://barudakwaluh.example.com/api/stage',
      { headers: { 'cf-connecting-ip': '198.51.100.12' } },
      makeEnv(),
    );
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('GET /api/widget-image same-origin PNG proxy (T-059 / A2)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('proxies all 5 official styles with redirect:error, image/png verification, nosniff, and s-maxage=300', async () => {
    const capturedCalls: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      capturedCalls.push({ url, redirect: init?.redirect });
      return new Response(SYNTHETIC_PNG_BYTES, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    const app = createApp({ fetchFn: mockFetch, nowSeconds: () => 1_765_000_000 });

    for (const style of DISCORD_WIDGET_STYLES) {
      const res = await app.request(
        `https://barudakwaluh.example.com/api/widget-image?style=${style}`,
        { headers: { 'cf-connecting-ip': '198.51.100.20' } },
        makeEnv(),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('public, s-maxage=300');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      const bodyBytes = new Uint8Array(await res.arrayBuffer());
      expect(bodyBytes).toEqual(SYNTHETIC_PNG_BYTES);
    }

    expect(capturedCalls).toEqual(
      DISCORD_WIDGET_STYLES.map((style) => ({
        url: `https://discord.com/api/guilds/${hubConfig.discord.guildId}/widget.png?style=${style}`,
        redirect: 'error',
      })),
    );
  });

  it('rejects invalid styles, non-PNG MIME types, forged PNG payloads, and upstream redirects', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('style=banner1')) {
        return new Response('<html>not png</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url.endsWith('style=banner2')) {
        return new Response('not-a-png-body', {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url.endsWith('style=banner3')) {
        throw new TypeError('redirect mode is set to error');
      }
      if (url.endsWith('style=banner4')) {
        return new Response('Widget Disabled', { status: 403 });
      }
      return new Response(SYNTHETIC_PNG_BYTES, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    const app = createApp({ fetchFn: mockFetch, nowSeconds: () => 1_765_000_000 });

    const invalidStyle = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=banner99',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(invalidStyle.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();

    const extraParam = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=shield&evil=1',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(extraParam.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();

    const wrongMime = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=banner1',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(wrongMime.status).toBe(502);

    const forgedBytes = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=banner2',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(forgedBytes.status).toBe(502);

    const redirectErr = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=banner3',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(redirectErr.status).toBe(502);

    const disabledWidget = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=banner4',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(disabledWidget.status).toBe(503);

    // Default style when omitted is 'shield'.
    const defaultStyle = await app.request(
      'https://barudakwaluh.example.com/api/widget-image',
      { headers: { 'cf-connecting-ip': '198.51.100.21' } },
      makeEnv(),
    );
    expect(defaultStyle.status).toBe(200);
  });

  it('respects modules.live flag and enforces 60/min/IP rate limit', async () => {
    const disabledApp = createApp({
      hubConfig: {
        ...hubConfig,
        modules: { ...hubConfig.modules, live: false },
      },
    });
    const disabledRes = await disabledApp.request(
      'https://barudakwaluh.example.com/api/widget-image?style=shield',
      undefined,
      makeEnv(),
    );
    expect(disabledRes.status).toBe(404);

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(SYNTHETIC_PNG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
    );
    const app = createApp({ fetchFn: mockFetch, nowSeconds: () => 1_765_000_000 });
    for (let i = 0; i < 60; i += 1) {
      const res = await app.request(
        'https://barudakwaluh.example.com/api/widget-image?style=shield',
        { headers: { 'cf-connecting-ip': '198.51.100.22' } },
        makeEnv(),
      );
      expect(res.status).toBe(200);
    }
    const limited = await app.request(
      'https://barudakwaluh.example.com/api/widget-image?style=shield',
      { headers: { 'cf-connecting-ip': '198.51.100.22' } },
      makeEnv(),
    );
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
