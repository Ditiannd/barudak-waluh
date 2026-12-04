import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb011_owner';
const BOT_TOKEN = 'synthetic_bot_token_for_tb011_owner';
const BASE_NOW = 1_765_600_000;

const ROLE_IDS = {
  owner: '100000000000000101',
  staff: '100000000000000102',
  customer: '100000000000000103',
  serverBot: '100000000000000104',
  memberOfTheWeek: '100000000000000105',
};

const OWNER_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
};

const OWNER_ID = '200000000000008001';
const STAFF_ID = '200000000000008002';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Owner Dashboard endpoints & bot roster (T-041 / TB-011 / BW-12, BW-13)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces owner-only writes, allows staff bot-list view, updates flags & bots with audit logs, and returns short-link totals', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${OWNER_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: OWNER_ID, username: 'owner1' }, roles: [ROLE_IDS.owner] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff1' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    await testEnv.DB.prepare(
      "INSERT INTO link_clicks (source, day, count) VALUES ('tiktok', '2026-12-04', 12)",
    ).run();

    const app = createApp({
      hubConfig: OWNER_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Staff denied on owner-only endpoints (403)
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/health`,
          { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
          makeEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/links`,
          { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
          makeEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/bots`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: SITE_ORIGIN,
              Cookie: `__Host-session=${staffSess.sessionId}`,
              'X-CSRF-Token': staffSess.csrfToken,
            },
            body: JSON.stringify({ name: 'Arcane', purpose: 'Leveling' }),
          },
          makeEnv(),
        )
      ).status,
    ).toBe(403);

    // Staff CAN read GET /api/owner/bots (DESIGN.md §6.2: staff view, owner edit)
    const staffBotsRes = await app.request(
      `${SITE_ORIGIN}/api/owner/bots`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(staffBotsRes.status).toBe(200);
    const botsBody = (await staffBotsRes.json()) as {
      bots: Array<{ name: string; purpose: string | null; hidden: boolean }>;
    };
    expect(botsBody.bots.length).toBeGreaterThanOrEqual(13);
    expect(botsBody.bots.find((b) => b.name === 'Jockie Music')?.purpose).toBe('Musik');

    // Owner reads health & quota (must never leak bot token or pepper)
    const healthRes = await app.request(
      `${SITE_ORIGIN}/api/owner/health`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(healthRes.status).toBe(200);
    const healthRaw = await healthRes.text();
    expect(healthRaw).not.toContain(BOT_TOKEN);
    expect(healthRaw).not.toContain(PEPPER);
    const healthBody = JSON.parse(healthRaw) as {
      d1: string;
      discordBotConfigured: boolean;
      quota: { workerRequestsLimit: number; warningRatio: number };
    };
    expect(healthBody.d1).toBe('ok');
    expect(healthBody.discordBotConfigured).toBe(true);
    expect(healthBody.quota.workerRequestsLimit).toBe(100_000);
    expect(healthBody.quota.warningRatio).toBe(0.7);

    // Owner toggles guest_chat_closed flag
    const flagRes = await app.request(
      `${SITE_ORIGIN}/api/owner/flags/guest_chat_closed`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ value: true }),
      },
      makeEnv(),
    );
    expect(flagRes.status).toBe(200);

    // Owner rejects non-HTTPS bot link (400) and saves valid HTTPS link (200)
    const badBotRes = await app.request(
      `${SITE_ORIGIN}/api/owner/bots`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ name: 'Arcane', link: 'javascript:alert(1)' }),
      },
      makeEnv(),
    );
    expect(badBotRes.status).toBe(400);

    const goodBotRes = await app.request(
      `${SITE_ORIGIN}/api/owner/bots`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({
          name: 'Arcane',
          purpose: 'Leveling & XP',
          link: 'https://arcane.bot/',
        }),
      },
      makeEnv(),
    );
    expect(goodBotRes.status).toBe(200);

    // Owner reads short-link totals
    const linksRes = await app.request(
      `${SITE_ORIGIN}/api/owner/links`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(linksRes.status).toBe(200);
    const linksBody = (await linksRes.json()) as {
      totals: Array<{ source: string; total: number }>;
    };
    expect(linksBody.totals).toContainEqual({ source: 'tiktok', total: 12 });
  });
});
