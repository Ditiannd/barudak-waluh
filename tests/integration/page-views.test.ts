import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { PAGE_VIEW_RATE_LIMIT_PER_MINUTE } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { writeBooleanFlag } from '../../apps/api/src/lib/kill-switch';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.dpdns.org';
const PEPPER = 'synthetic_session_pepper_for_bw18_pageviews';
const BOT_TOKEN = 'synthetic_bot_token_for_bw18_pageviews';
// 2026-12-17T06:00:00Z -> 2026-12-17 13:00 Asia/Jakarta
const BASE_NOW = 1_797_487_200;

const ROLE_IDS = {
  owner: '100000000000000101',
  staff: '100000000000000102',
  customer: '100000000000000103',
  serverBot: '100000000000000104',
  memberOfTheWeek: '100000000000000105',
};

const TEST_HUB = {
  ...hubConfig,
  site: {
    ...hubConfig.site,
    url: SITE_ORIGIN,
  },
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
};

const OWNER_ID = '200000000000009001';
const STAFF_ID = '200000000000009002';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Privacy-friendly aggregate page-view counters (BW-18)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('records allow-listed public paths with zero cookies, zero IP storage, and rejects disallowed paths and cross-origin requests', async () => {
    const app = createApp({
      hubConfig: TEST_HUB,
      nowSeconds: () => BASE_NOW,
    });

    // Cross-origin rejected (403)
    const crossOriginRes = await app.request(
      `${SITE_ORIGIN}/api/metrics/pageview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ path: '/' }),
      },
      makeEnv(),
    );
    expect(crossOriginRes.status).toBe(403);

    // Disallowed private/API/query paths rejected (400)
    for (const badPath of ['/dashboard', '/api/health', '/auth/login', '/?utm=1']) {
      const badRes = await app.request(
        `${SITE_ORIGIN}/api/metrics/pageview`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            'Sec-Fetch-Site': 'same-origin',
            'CF-Connecting-IP': '203.0.113.10',
          },
          body: JSON.stringify({ path: badPath }),
        },
        makeEnv(),
      );
      expect(badRes.status).toBe(400);
    }

    // Valid allow-listed path increments aggregate counter and sets no cookie
    const okRes1 = await app.request(
      `${SITE_ORIGIN}/api/metrics/pageview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.10',
        },
        body: JSON.stringify({ path: '/' }),
      },
      makeEnv(),
    );
    expect(okRes1.status).toBe(204);
    expect(okRes1.headers.get('set-cookie')).toBeNull();
    expect(okRes1.headers.get('cache-control')).toBe('no-store');

    const okRes2 = await app.request(
      `${SITE_ORIGIN}/api/metrics/pageview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.11',
        },
        body: JSON.stringify({ path: '/' }),
      },
      makeEnv(),
    );
    expect(okRes2.status).toBe(204);

    // Inspect D1 page_views directly: only (day, path, views), zero IP data
    const rows = await testEnv.DB.prepare('SELECT day, path, views FROM page_views').all<{
      day: string;
      path: string;
      views: number;
    }>();
    expect(rows.results).toEqual([{ day: '2026-12-17', path: '/', views: 2 }]);
    expect(JSON.stringify(rows.results)).not.toContain('203.0.113');
  });

  it('respects global read_only_mode and enforces per-IP minute rate limits', async () => {
    const app = createApp({
      hubConfig: TEST_HUB,
      nowSeconds: () => BASE_NOW,
    });

    // Enable read_only_mode -> blocked with 503
    await writeBooleanFlag(testEnv.DB, 'read_only_mode', true, OWNER_ID, BASE_NOW);
    const readOnlyRes = await app.request(
      `${SITE_ORIGIN}/api/metrics/pageview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'CF-Connecting-IP': '203.0.113.20',
        },
        body: JSON.stringify({ path: '/privacy' }),
      },
      makeEnv(),
    );
    expect(readOnlyRes.status).toBe(503);

    // Disable read_only_mode and exhaust per-IP minute rate limit
    await writeBooleanFlag(testEnv.DB, 'read_only_mode', false, OWNER_ID, BASE_NOW);
    for (let i = 0; i < PAGE_VIEW_RATE_LIMIT_PER_MINUTE; i++) {
      const res = await app.request(
        `${SITE_ORIGIN}/api/metrics/pageview`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            'CF-Connecting-IP': '203.0.113.21',
          },
          body: JSON.stringify({ path: '/en' }),
        },
        makeEnv(),
      );
      expect(res.status).toBe(204);
    }

    const limitedRes = await app.request(
      `${SITE_ORIGIN}/api/metrics/pageview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'CF-Connecting-IP': '203.0.113.21',
        },
        body: JSON.stringify({ path: '/en' }),
      },
      makeEnv(),
    );
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('exposes 7d/30d aggregate summary only to Owner and prunes rows older than 90 days at midnight', async () => {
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

    // Seed rows across 7d, 30d, and >90d windows relative to 2026-12-17
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        "INSERT INTO page_views (day, path, views) VALUES ('2026-12-17', '/', 10)",
      ),
      testEnv.DB.prepare("INSERT INTO page_views (day, path, views) VALUES ('2026-12-12', '/', 5)"),
      testEnv.DB.prepare(
        "INSERT INTO page_views (day, path, views) VALUES ('2026-11-25', '/', 20)",
      ),
      testEnv.DB.prepare(
        "INSERT INTO page_views (day, path, views) VALUES ('2026-12-16', '/privacy', 4)",
      ),
      testEnv.DB.prepare(
        "INSERT INTO page_views (day, path, views) VALUES ('2026-08-01', '/en', 99)",
      ),
    ]);

    const app = createApp({
      hubConfig: TEST_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => BASE_NOW,
    });

    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: BASE_NOW,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: BASE_NOW,
    });

    // Unauthenticated -> 401; Staff -> 403
    expect((await app.request(`${SITE_ORIGIN}/api/owner/pageviews`, {}, makeEnv())).status).toBe(
      401,
    );
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/pageviews`,
          { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
          makeEnv(),
        )
      ).status,
    ).toBe(403);

    // Owner receives accurate 7d & 30d aggregates (ignoring >30d row)
    const ownerRes = await app.request(
      `${SITE_ORIGIN}/api/owner/pageviews`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(ownerRes.status).toBe(200);
    const body = (await ownerRes.json()) as {
      total7d: number;
      total30d: number;
      paths: Array<{ path: string; views7d: number; views30d: number }>;
    };
    expect(body.total7d).toBe(19);
    expect(body.total30d).toBe(39);
    expect(body.paths).toEqual([
      { path: '/', views7d: 15, views30d: 35 },
      { path: '/privacy', views7d: 4, views30d: 4 },
    ]);

    // Midnight scheduler tick (2026-12-17 00:00 Asia/Jakarta = 2026-12-16T17:00:00Z) prunes >90d row
    const midnightMs = Date.parse('2026-12-16T17:00:00.000Z');
    await runScheduledTick({
      scheduledTimeMs: midnightMs,
      config: TEST_HUB,
      env: makeEnv(),
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: vi.fn<typeof fetch>(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/members')) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ id: TEST_HUB.discord.guildId, approximate_presence_count: 5 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
      sleepFn: async () => {},
    });

    const oldRow = await testEnv.DB.prepare(
      "SELECT views FROM page_views WHERE day = '2026-08-01' AND path = '/en'",
    ).first<{ views: number }>();
    expect(oldRow).toBeNull();

    const recentRow = await testEnv.DB.prepare(
      "SELECT views FROM page_views WHERE day = '2026-12-17' AND path = '/'",
    ).first<{ views: number }>();
    expect(recentRow?.views).toBe(10);
  });
});
