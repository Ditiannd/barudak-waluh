import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { GUEST_RETENTION_SECONDS } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { hashRateLimitIdentifier } from '../../apps/api/src/lib/rate-limit';
import { purgeExpiredGuestMessages } from '../../apps/api/src/routes/guest-chat';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SYNTHETIC_PEPPER = 'synthetic_guest_session_pepper_12345';
const SYNTHETIC_TURNSTILE_SECRET = 'synthetic_turnstile_secret_12345';
const SYNTHETIC_BOT_TOKEN = 'synthetic_bot_token_12345';
const SYNTHETIC_TAMU_WEBHOOK = [
  'https://discord.com',
  'api/webhooks/100000000000000088',
  'synthetic_tamu_webhook_secret_token',
].join('/');

const TEST_CONFIG = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    lobby: '100000000000000055',
  },
  modules: {
    ...hubConfig.modules,
    guestChat: true,
  },
};

function createBaseEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: SYNTHETIC_PEPPER,
    TURNSTILE_SECRET: SYNTHETIC_TURNSTILE_SECRET,
    DISCORD_BOT_TOKEN: SYNTHETIC_BOT_TOKEN,
    WEBHOOK_TAMU: SYNTHETIC_TAMU_WEBHOOK,
  };
}

function extractCookiePair(setCookie: string | null): string {
  const pair = setCookie?.split(';')[0]?.trim() ?? '';
  if (!pair) {
    throw new Error('Missing Set-Cookie header');
  }
  return pair;
}

describe('Tanya dulu guest chat Worker routes and D1 persistence (TB-004 / BW-04)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('creates signed __Host-guest session, relays via WEBHOOK_TAMU with no mentions, and reads cached thread', async () => {
    let now = 1_764_780_000;
    const mockFetch = vi.fn<typeof fetch>(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (urlStr.includes('/webhooks/')) {
        return new Response(JSON.stringify({ id: '100000000000000801' }), { status: 200 });
      }
      if (urlStr.includes('/channels/100000000000000055/messages')) {
        return new Response(
          JSON.stringify([
            {
              id: '100000000000000801',
              content: 'Halo penghuni',
              timestamp: '2026-12-03T04:40:00.000Z',
              webhook_id: '100000000000000088',
              author: { id: '100000000000000088', username: 'Tamu · Raka', bot: true },
            },
            {
              id: '100000000000000802',
              content: 'Halo juga, sini mampir!',
              timestamp: '2026-12-03T04:40:05.000Z',
              webhook_id: null,
              author: { id: '100000000000000105', username: 'member_two' },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const envBindings = createBaseEnv();

    // 1. Create guest session
    const sessionRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/session',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '198.51.100.10',
        },
        body: JSON.stringify({ nickname: 'Raka', turnstileToken: 'tok_valid' }),
      },
      envBindings,
    );
    expect(sessionRes.status).toBe(201);
    const setCookie = sessionRes.headers.get('set-cookie');
    expect(setCookie).toContain('__Host-guest=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    const cookieHeader = extractCookiePair(setCookie);

    // 2. Post guest message
    const msgRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '198.51.100.10',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Halo penghuni' }),
      },
      envBindings,
    );
    expect(msgRes.status).toBe(201);
    const msgJson = (await msgRes.json()) as { id: string; nickname: string; content: string };
    expect(msgJson.id).toBe('100000000000000801');
    expect(msgJson.nickname).toBe('Raka');

    // Verify webhook payload enforces Tamu prefix + allowed_mentions none + never leaks webhook URL
    const webhookCall = mockFetch.mock.calls.find(([u]) => String(u).includes('/webhooks/'));
    expect(webhookCall).toBeDefined();
    const webhookBody = JSON.parse(String(webhookCall?.[1]?.body ?? '{}')) as {
      username: string;
      content: string;
      allowed_mentions: { parse: string[] };
    };
    expect(webhookBody.username).toBe('Tamu · Raka');
    expect(webhookBody.allowed_mentions).toEqual({ parse: [] });
    expect(JSON.stringify(msgJson)).not.toContain('synthetic_tamu_webhook_secret_token');

    const storedRow = await testEnv.DB.prepare(
      'SELECT message_id, nickname FROM guest_messages WHERE message_id = ?',
    )
      .bind('100000000000000801')
      .first<{ message_id: string; nickname: string }>();
    expect(storedRow).toEqual({ message_id: '100000000000000801', nickname: 'Raka' });

    // 3. Read guest thread (cached 4 s)
    const threadRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/thread',
      undefined,
      envBindings,
    );
    expect(threadRes.status).toBe(200);
    expect(threadRes.headers.get('cache-control')).toBe('public, s-maxage=4');
    const threadBody = (await threadRes.json()) as {
      closed: boolean;
      stale: boolean;
      messages: Array<{ id: string; authorKind: string }>;
    };
    expect(threadBody.closed).toBe(false);
    expect(threadBody.stale).toBe(false);
    expect(threadBody.messages).toHaveLength(2);
    expect(threadBody.messages[0]?.authorKind).toBe('guest');
    expect(threadBody.messages[1]?.authorKind).toBe('member');

    // Within 4 s cache window, Discord messages API is not called a second time.
    now += 2;
    await app.request('https://barudakwaluh.netlify.app/api/guest/thread', undefined, envBindings);
    const channelCalls = mockFetch.mock.calls.filter(([u]) =>
      String(u).includes('/channels/100000000000000055/messages'),
    );
    expect(channelCalls).toHaveLength(1);
  });

  it('rejects missing/tampered cookie (401), cross-origin POST (403), links, mentions, cooldown 429, muted 403, and closed 503', async () => {
    let now = 1_764_781_000;
    let nextMessageId = 100000000000000810n;
    const mockFetch = vi.fn<typeof fetch>(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (urlStr.includes('/webhooks/')) {
        nextMessageId += 1n;
        return new Response(JSON.stringify({ id: nextMessageId.toString() }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const envBindings = createBaseEnv();

    // Cross-origin rejected
    const crossOrigin = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ content: 'halo' }),
      },
      envBindings,
    );
    expect(crossOrigin.status).toBe(403);

    // Missing / tampered cookie rejected with 401
    const unauth = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          Cookie: '__Host-guest=tampered.value.bad',
        },
        body: JSON.stringify({ content: 'halo' }),
      },
      envBindings,
    );
    expect(unauth.status).toBe(401);

    // Create valid session
    const sessionRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/session',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({ nickname: 'Dina', turnstileToken: 'tok_valid' }),
      },
      envBindings,
    );
    const cookieHeader = extractCookiePair(sessionRes.headers.get('set-cookie'));
    const sessionIdHex = cookieHeader.split('=')[1]?.split('.')[0] ?? '';

    // Links and mentions blocked with 400
    const badLink = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'join https://discord.gg/abc' }),
      },
      envBindings,
    );
    expect(badLink.status).toBe(400);

    // First valid message succeeds
    const firstMsg = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Ada game apa malam ini?' }),
      },
      envBindings,
    );
    expect(firstMsg.status).toBe(201);

    // Immediate second message within 3 s cooldown returns 429 with Retry-After
    now += 1;
    const fastSecond = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Pesan kedua' }),
      },
      envBindings,
    );
    expect(fastSecond.status).toBe(429);
    expect(fastSecond.headers.get('retry-after')).toBeTruthy();

    // Once the 3 s cooldown elapses (+3 s total from first message), sending succeeds
    now += 2;
    const afterCooldown = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Pesan setelah cooldown 3 detik' }),
      },
      envBindings,
    );
    expect(afterCooldown.status).toBe(201);

    // Mute session in D1 -> 403
    now += 20;
    const sessionHash = await hashRateLimitIdentifier(sessionIdHex, SYNTHETIC_PEPPER);
    await testEnv.DB.prepare(
      'INSERT INTO guest_mutes (session_hash, until, by_user_id, created_at) VALUES (?, NULL, ?, ?)',
    )
      .bind(sessionHash, '100000000000000001', now)
      .run();

    const mutedRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'CF-Connecting-IP': '198.51.100.20',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Setelah dimute' }),
      },
      envBindings,
    );
    expect(mutedRes.status).toBe(403);

    // Kill-switch closed flag -> GET /thread reports closed: true, POST returns 503
    await testEnv.DB.prepare(
      "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('guest_chat_closed', 'true', 'owner-cli', ?)",
    )
      .bind(now)
      .run();

    const closedPost = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Saat ditutup' }),
      },
      envBindings,
    );
    expect(closedPost.status).toBe(503);

    const closedThread = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/thread',
      undefined,
      envBindings,
    );
    expect(closedThread.status).toBe(200);
    const closedJson = (await closedThread.json()) as { closed: boolean };
    expect(closedJson.closed).toBe(true);
  });

  it('allows up to config.limits.guestMessagesPerDay (20/day) per session and rejects the 21st with 429', async () => {
    let now = 1_764_785_000;
    let nextMessageId = 100000000000001000n;
    const mockFetch = vi.fn<typeof fetch>(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('turnstile/v0/siteverify')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (urlStr.includes('/webhooks/')) {
        nextMessageId += 1n;
        return new Response(JSON.stringify({ id: nextMessageId.toString() }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    });

    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const envBindings = createBaseEnv();

    const sessionRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/session',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '198.51.100.30',
        },
        body: JSON.stringify({ nickname: 'Budi', turnstileToken: 'tok_valid' }),
      },
      envBindings,
    );
    expect(sessionRes.status).toBe(201);
    const cookieHeader = extractCookiePair(sessionRes.headers.get('set-cookie'));

    const dailyLimit = TEST_CONFIG.limits.guestMessagesPerDay;
    expect(dailyLimit).toBe(20);

    for (let i = 1; i <= dailyLimit; i += 1) {
      now += 15;
      const res = await app.request(
        'https://barudakwaluh.netlify.app/api/guest/messages',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://barudakwaluh.netlify.app',
            'Sec-Fetch-Site': 'same-origin',
            'CF-Connecting-IP': '198.51.100.30',
            Cookie: cookieHeader,
          },
          body: JSON.stringify({ content: `Pesan harian nomor ${i}` }),
        },
        envBindings,
      );
      expect(res.status, `message #${i} should be allowed`).toBe(201);
    }

    now += 15;
    const overLimitRes = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/messages',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '198.51.100.30',
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ content: 'Pesan ke 21 melebihi batas harian' }),
      },
      envBindings,
    );
    expect(overLimitRes.status).toBe(429);
    expect(overLimitRes.headers.get('retry-after')).toBeTruthy();
    const overLimitBody = (await overLimitRes.json()) as {
      error: { code: string; message: string };
    };
    expect(overLimitBody.error.code).toBe('RATE_LIMITED');
    expect(overLimitBody.error.message).toContain('Daily guest message limit');
  });

  it('purges guest_messages older than 7 days while keeping recent messages', async () => {
    const now = 1_764_782_000;
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        'INSERT INTO guest_messages (message_id, session_hash, nickname, created_at) VALUES (?, ?, ?, ?)',
      ).bind('100000000000000901', 'hash_old', 'OldGuest', now - GUEST_RETENTION_SECONDS - 10),
      testEnv.DB.prepare(
        'INSERT INTO guest_messages (message_id, session_hash, nickname, created_at) VALUES (?, ?, ?, ?)',
      ).bind('100000000000000902', 'hash_new', 'NewGuest', now - 60),
    ]);

    const purged = await purgeExpiredGuestMessages(testEnv.DB, now);
    expect(purged).toBe(1);

    const remaining = await testEnv.DB.prepare('SELECT message_id FROM guest_messages').all<{
      message_id: string;
    }>();
    expect(remaining.results.map((r) => r.message_id)).toEqual(['100000000000000902']);
  });
});
