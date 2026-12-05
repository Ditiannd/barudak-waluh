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
const PEPPER = 'synthetic_session_pepper_for_tb012_site_content';
const BOT_TOKEN = 'synthetic_bot_token_for_tb012_site_content';
const BASE_NOW = 1_765_800_000;

const ROLE_IDS = {
  owner: '100000000000001201',
  staff: '100000000000001202',
  customer: '100000000000001203',
  serverBot: '100000000000001204',
  memberOfTheWeek: '100000000000001205',
};

const OWNER_ID = '200000000000012001';
const STAFF_ID = '200000000000012002';

const EDITOR_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: '100000000000001200',
    roleIds: ROLE_IDS,
  },
  modules: {
    ...hubConfig.modules,
    home: true,
    dashboard: true,
  },
};

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Website text editor routes (TB-012 / BW-14)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('denies staff/stale sessions, saves allow-listed text, invalidates 5-min D1 cache immediately, records history + audit_log, and resets on empty string', async () => {
    let now = BASE_NOW;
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

    const app = createApp({
      hubConfig: EDITOR_HUB,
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

    // 1. Public GET /api/content starts empty with 5-minute Cache-Control
    const initialPublicRes = await app.request(
      `${SITE_ORIGIN}/api/content?locale=id`,
      {},
      makeEnv(),
    );
    expect(initialPublicRes.status).toBe(200);
    expect(initialPublicRes.headers.get('cache-control')).toBe('public, s-maxage=300');
    const initialPublicBody = (await initialPublicRes.json()) as {
      locale: string;
      entries: Record<string, string>;
    };
    expect(initialPublicBody.locale).toBe('id');
    expect(initialPublicBody.entries).toEqual({});

    // 2. Staff is denied on GET /api/owner/content and PUT /api/owner/content/:key (403)
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/content`,
          { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
          makeEnv(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/content/hero.pitch`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: SITE_ORIGIN,
              Cookie: `__Host-session=${staffSess.sessionId}`,
              'X-CSRF-Token': staffSess.csrfToken,
            },
            body: JSON.stringify({ locale: 'id', value: 'Percobaan staff' }),
          },
          makeEnv(),
        )
      ).status,
    ).toBe(403);

    // 3. Rejects unknown content keys (400)
    expect(
      (
        await app.request(
          `${SITE_ORIGIN}/api/owner/content/not.allowed.key`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Origin: SITE_ORIGIN,
              Cookie: `__Host-session=${ownerSess.sessionId}`,
              'X-CSRF-Token': ownerSess.csrfToken,
            },
            body: JSON.stringify({ locale: 'id', value: 'Teks baru' }),
          },
          makeEnv(),
        )
      ).status,
    ).toBe(400);

    // 4. Owner updates hero.pitch -> immediately invalidates D1 cache so GET /api/content reflects it
    const putRes1 = await app.request(
      `${SITE_ORIGIN}/api/owner/content/hero.pitch`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({
          locale: 'id',
          value: '  Nongkrong santai\u202E bareng barudak tiap malam.  ',
        }),
      },
      makeEnv(),
    );
    expect(putRes1.status).toBe(200);
    expect(putRes1.headers.get('cache-control')).toBe('no-store');

    const updatedPublicRes = await app.request(
      `${SITE_ORIGIN}/api/content?locale=id`,
      {},
      makeEnv(),
    );
    expect(updatedPublicRes.status).toBe(200);
    const updatedPublicBody = (await updatedPublicRes.json()) as {
      entries: Record<string, string>;
    };
    expect(updatedPublicBody.entries['hero.pitch']).toBe(
      'Nongkrong santai bareng barudak tiap malam.',
    );

    // 5. Second edit + reset records full history chain and audit_log
    now += 10;
    const putRes2 = await app.request(
      `${SITE_ORIGIN}/api/owner/content/hero.pitch`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ locale: 'id', value: '' }),
      },
      makeEnv(),
    );
    expect(putRes2.status).toBe(200);
    const putBody2 = (await putRes2.json()) as { reset: boolean; value: string };
    expect(putBody2.reset).toBe(true);
    expect(putBody2.value).toBe('');

    const afterResetPublic = await app.request(
      `${SITE_ORIGIN}/api/content?locale=id`,
      {},
      makeEnv(),
    );
    const afterResetBody = (await afterResetPublic.json()) as { entries: Record<string, string> };
    expect(afterResetBody.entries).toEqual({});

    const ownerContentRes = await app.request(
      `${SITE_ORIGIN}/api/owner/content`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(ownerContentRes.status).toBe(200);
    const ownerContentBody = (await ownerContentRes.json()) as {
      entries: unknown[];
      history: Array<{ key: string; value: string; previousValue: string | null }>;
    };
    expect(ownerContentBody.entries).toHaveLength(0);
    expect(ownerContentBody.history).toHaveLength(2);
    expect(ownerContentBody.history[0]).toMatchObject({
      key: 'hero.pitch',
      value: '',
      previousValue: 'Nongkrong santai bareng barudak tiap malam.',
    });
    expect(ownerContentBody.history[1]).toMatchObject({
      key: 'hero.pitch',
      value: 'Nongkrong santai bareng barudak tiap malam.',
      previousValue: null,
    });

    const auditCount = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'site_content_updated' AND actor_id = ?1",
    )
      .bind(OWNER_ID)
      .first<{ n: number }>();
    expect(Number(auditCount?.n ?? 0)).toBe(2);

    // 6. Stale Owner session (> 30 min) is rejected on PUT /api/owner/content/:key (fresh-login requirement)
    now += 1_805;
    const staleRes = await app.request(
      `${SITE_ORIGIN}/api/owner/content/hero.pitch`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ locale: 'id', value: 'Sesi lama ditolak' }),
      },
      makeEnv(),
    );
    expect([401, 403]).toContain(staleRes.status);
  });

  it('enforces 20/min per-user write rate limit and records rate_limit_hit telemetry', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({ user: { id: OWNER_ID, username: 'owner1' }, roles: [ROLE_IDS.owner] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const app = createApp({
      hubConfig: EDITOR_HUB,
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

    for (let i = 0; i < 20; i += 1) {
      const res = await app.request(
        `${SITE_ORIGIN}/api/owner/content/faq.a1`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${ownerSess.sessionId}`,
            'X-CSRF-Token': ownerSess.csrfToken,
          },
          body: JSON.stringify({ locale: 'id', value: `Jawaban FAQ revisi ${i + 1}` }),
        },
        makeEnv(),
      );
      expect(res.status).toBe(200);
    }

    const res21 = await app.request(
      `${SITE_ORIGIN}/api/owner/content/faq.a1`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ locale: 'id', value: 'Melewati batas' }),
      },
      makeEnv(),
    );
    expect(res21.status).toBe(429);

    const rlEvent = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE kind = 'rate_limit_hit' AND user_id = ?1",
    )
      .bind(OWNER_ID)
      .first<{ n: number }>();
    expect(Number(rlEvent?.n ?? 0)).toBe(1);
  });

  it('honours modules.home and modules.dashboard flags with 404 when disabled', async () => {
    const disabledApp = createApp({
      hubConfig: {
        ...hubConfig,
        modules: { ...hubConfig.modules, home: false, dashboard: false },
      },
      nowSeconds: () => BASE_NOW,
    });

    expect(
      (await disabledApp.request(`${SITE_ORIGIN}/api/content?locale=id`, {}, makeEnv())).status,
    ).toBe(404);
    expect(
      (await disabledApp.request(`${SITE_ORIGIN}/api/owner/content`, {}, makeEnv())).status,
    ).toBe(404);
  });
});
