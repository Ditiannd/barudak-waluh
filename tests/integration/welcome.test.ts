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
const PEPPER = 'synthetic_session_pepper_for_tb024_welcome';
const BOT_TOKEN = 'synthetic_bot_token_for_tb024_welcome';
const BASE_NOW = 1_765_700_000;

const ROLE_IDS = {
  owner: '100000000000000301',
  staff: '100000000000000302',
  customer: '100000000000000303',
  serverBot: '100000000000000304',
  memberOfTheWeek: '100000000000000305',
};
const SELF_ASSIGN_ROLE_ID = '100000000000000399';
const MEMBER_ID = '200000000000007001';

const WELCOME_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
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

describe('Newcomer welcome flow routes (TB-024 / BW-32)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('requires auth, auto-detects pick_role from Discord roles, tracks self-reported steps, and keeps auto-role off by default', async () => {
    const now = BASE_NOW;
    const rolePutCalls: string[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if ((init?.method ?? 'GET') === 'PUT' && url.includes('/roles/')) {
        rolePutCalls.push(url);
        return new Response(null, { status: 204 });
      }
      if (url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'newcomer1' },
            roles: [SELF_ASSIGN_ROLE_ID],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: WELCOME_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // 1. Unauthenticated -> 401
    const unauth = await app.fetch(new Request(`${SITE_ORIGIN}/api/welcome`), makeEnv());
    expect(unauth.status).toBe(401);

    const sess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 2. GET /api/welcome auto-completes pick_role because member holds SELF_ASSIGN_ROLE_ID
    const getRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        headers: { Cookie: `__Host-session=${sess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(getRes.status).toBe(200);
    const state1 = (await getRes.json()) as {
      completedCount: number;
      totalCount: number;
      autoRoleEnabled: boolean;
      customerRoleGranted: boolean;
      steps: Array<{ step: string; done: boolean; mode: string }>;
    };
    expect(state1.completedCount).toBe(1);
    expect(state1.totalCount).toBe(4);
    expect(state1.autoRoleEnabled).toBe(false);
    expect(state1.customerRoleGranted).toBe(false);
    expect(state1.steps.find((s) => s.step === 'pick_role')?.done).toBe(true);

    // 3. Rejects client attempting to spoof pick_role via PATCH
    const spoofRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
        body: JSON.stringify({ step: 'pick_role', done: true }),
      }),
      makeEnv(),
    );
    expect(spoofRes.status).toBe(400);

    // 4. Completing read_rules with autoRole OFF does NOT call Discord role-grant
    const rulesRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
        body: JSON.stringify({ step: 'read_rules', done: true }),
      }),
      makeEnv(),
    );
    expect(rulesRes.status).toBe(200);
    expect(rolePutCalls).toHaveLength(0);
    const state2 = (await rulesRes.json()) as { completedCount: number };
    expect(state2.completedCount).toBe(2);

    // 5. Completing say_hi and join_voice reaches 4/4
    for (const step of ['say_hi', 'join_voice']) {
      const stepRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/welcome`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${sess.sessionId}`,
            'X-CSRF-Token': sess.csrfToken,
          },
          body: JSON.stringify({ step, done: true }),
        }),
        makeEnv(),
      );
      expect(stepRes.status).toBe(200);
    }

    // 6. DELETE /api/me clears welcome_progress rows
    const delRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
      }),
      makeEnv(),
    );
    expect(delRes.status).toBe(200);
    const remaining = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM welcome_progress WHERE user_id = ?1',
    )
      .bind(MEMBER_ID)
      .first<{ cnt: number }>();
    expect(remaining?.cnt).toBe(0);
  });

  it('grants Customer role via Discord REST and writes audit_log when welcome.autoRole is enabled', async () => {
    const now = BASE_NOW;
    const autoRoleHub = {
      ...WELCOME_HUB,
      welcome: { autoRole: true },
    };
    const rolePutCalls: Array<{ url: string; reason: string | null }> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if ((init?.method ?? 'GET') === 'PUT' && url.includes('/roles/')) {
        const headers = new Headers(init?.headers);
        rolePutCalls.push({ url, reason: headers.get('X-Audit-Log-Reason') });
        return new Response(null, { status: 204 });
      }
      if (url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'newcomer2' },
            roles: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: autoRoleHub,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const sess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const patchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
        body: JSON.stringify({ step: 'read_rules', done: true }),
      }),
      makeEnv(),
    );
    expect(patchRes.status).toBe(200);
    const body = (await patchRes.json()) as {
      autoRoleEnabled: boolean;
      customerRoleGranted: boolean;
    };
    expect(body.autoRoleEnabled).toBe(true);
    expect(body.customerRoleGranted).toBe(true);
    expect(rolePutCalls).toHaveLength(1);
    expect(rolePutCalls[0]?.url).toContain(`/members/${MEMBER_ID}/roles/${ROLE_IDS.customer}`);
    expect(rolePutCalls[0]?.reason).toContain('welcome%20auto-role');

    const audit = await testEnv.DB.prepare(
      "SELECT action, target FROM audit_log WHERE action = 'welcome_auto_role_granted'",
    ).first<{ action: string; target: string }>();
    expect(audit?.target).toBe(ROLE_IDS.customer);
  });
});
