import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb025_birthdays';
const BOT_TOKEN = 'synthetic_bot_token_for_tb025_birthdays';

// 2026-12-05 00:00 Asia/Jakarta (2026-12-04 17:00 UTC) -> day=5, month=12, triggers daily_midnight
const MIDNIGHT_JAKARTA = Math.floor(Date.parse('2026-12-04T17:00:00Z') / 1000);

const ROLE_IDS = {
  owner: '100000000000000701',
  staff: '100000000000000702',
  customer: '100000000000000703',
  serverBot: '100000000000000704',
  memberOfTheWeek: '100000000000000705',
};

const MEMBER_PUBLIC_ID = '200000000000007001';
const MEMBER_PRIVATE_ID = '200000000000007002';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000778',
    ideas: '100000000000000779',
    birthdays: '100000000000000780',
    giveaways: '100000000000000781',
  },
  modules: {
    ...hubConfig.modules,
    community: true,
  },
};

describe('Birthdays opt-in routes, privacy, and midnight greeting (TB-025 / BW-25)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 when modules.community is disabled', async () => {
    const app = createApp({
      hubConfig: { ...COMMUNITY_HUB, modules: { ...COMMUNITY_HUB.modules, community: false } },
      nowSeconds: () => MIDNIGHT_JAKARTA,
    });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/birthdays/today`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(res.status).toBe(404);
  });

  it('enforces no-year schema, public-only today strip, idempotent midnight greeting with allowed_mentions none, export, and delete', async () => {
    const channelMessages: Array<{ content: string; allowed_mentions: { parse: string[] } }> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes(`/guilds/${COMMUNITY_HUB.discord.guildId}?with_counts=true`)) {
        return new Response(
          JSON.stringify({
            id: COMMUNITY_HUB.discord.guildId,
            approximate_member_count: 10,
            approximate_presence_count: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/widget.json')) {
        return new Response(
          JSON.stringify({
            id: COMMUNITY_HUB.discord.guildId,
            name: 'BW',
            instant_invite: null,
            presence_count: 0,
            members: [],
            channels: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/members?limit=1000')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(`/channels/${COMMUNITY_HUB.channels.birthdays}/messages`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          content: string;
          allowed_mentions: { parse: string[] };
        };
        channelMessages.push(body);
        return new Response(JSON.stringify({ id: '900000000000007001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${MEMBER_PUBLIC_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_PUBLIC_ID, username: 'pubUser' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_PRIVATE_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_PRIVATE_ID, username: 'privUser' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => MIDNIGHT_JAKARTA,
    });

    const pubSess = await createSession(testEnv.DB, {
      userId: MEMBER_PUBLIC_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: MIDNIGHT_JAKARTA,
    });
    const privSess = await createSession(testEnv.DB, {
      userId: MEMBER_PRIVATE_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: MIDNIGHT_JAKARTA,
    });

    // 1. Rejects payload attempting to store a birth year (400)
    const yearReject = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/birthday`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${pubSess.sessionId}`,
          'X-CSRF-Token': pubSess.csrfToken,
        },
        body: JSON.stringify({ day: 5, month: 12, year: 2000, public: true }),
      }),
      workerEnv,
    );
    expect(yearReject.status).toBe(400);

    // 2. Public member and private member both save Dec 5
    const savePub = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/birthday`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${pubSess.sessionId}`,
          'X-CSRF-Token': pubSess.csrfToken,
        },
        body: JSON.stringify({ day: 5, month: 12, public: true }),
      }),
      workerEnv,
    );
    expect(savePub.status).toBe(200);

    const savePriv = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/birthday`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${privSess.sessionId}`,
          'X-CSRF-Token': privSess.csrfToken,
        },
        body: JSON.stringify({ day: 5, month: 12, public: false }),
      }),
      workerEnv,
    );
    expect(savePriv.status).toBe(200);

    // 3. GET /api/birthdays/today returns ONLY the public member, never the private member
    const todayRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/birthdays/today`), workerEnv);
    expect(todayRes.status).toBe(200);
    expect(todayRes.headers.get('Cache-Control')).toBe('public, s-maxage=300');
    const todayBody = (await todayRes.json()) as {
      date: { day: number; month: number };
      birthdays: Array<{ userId: string }>;
    };
    expect(todayBody.date).toEqual({ day: 5, month: 12 });
    expect(todayBody.birthdays).toHaveLength(1);
    expect(todayBody.birthdays[0]?.userId).toBe(MEMBER_PUBLIC_ID);

    // 4. Midnight scheduler sends ONE greeting with allowed_mentions none and omits private member
    await runScheduledTick({
      scheduledTimeMs: MIDNIGHT_JAKARTA * 1000,
      config: COMMUNITY_HUB,
      env: workerEnv,
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    // Repeat tick on same midnight -> idempotent (still only 1 message)
    await runScheduledTick({
      scheduledTimeMs: MIDNIGHT_JAKARTA * 1000,
      config: COMMUNITY_HUB,
      env: workerEnv,
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(channelMessages).toHaveLength(1);
    expect(channelMessages[0]?.allowed_mentions).toEqual({ parse: [] });
    expect(channelMessages[0]?.content).toContain(MEMBER_PUBLIC_ID);
    expect(channelMessages[0]?.content).not.toContain(MEMBER_PRIVATE_ID);

    // 5. GET /api/me/export includes birthday; DELETE /api/me removes it cleanly
    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${pubSess.sessionId}` },
      }),
      workerEnv,
    );
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      birthday: { day: number; month: number; public: boolean } | null;
    };
    expect(exported.birthday).toEqual({ day: 5, month: 12, public: true });

    const delMe = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${pubSess.sessionId}`,
          'X-CSRF-Token': pubSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(delMe.status).toBe(200);

    const remaining = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM birthdays WHERE user_id = ?1',
    )
      .bind(MEMBER_PUBLIC_ID)
      .first<{ n: number }>();
    expect(Number(remaining?.n ?? 0)).toBe(0);

    // 6. Private member can remove their birthday directly via DELETE /api/birthday
    const delBday = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/birthday`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${privSess.sessionId}`,
          'X-CSRF-Token': privSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(delBday.status).toBe(200);
    expect(((await delBday.json()) as { birthday: unknown }).birthday).toBeNull();
  });
});
