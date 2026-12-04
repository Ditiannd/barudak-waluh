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
const PEPPER = 'synthetic_session_pepper_for_r3_security_review';
const BOT_TOKEN = 'synthetic_bot_token_for_r3_security_review';
const STAFF_ALERT_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '123456789012345678',
  'synthetic_r3_staff_alert_token',
].join('/');
const BASE_NOW = 1_765_800_000;

const ROLE_IDS = {
  owner: '100000000000000401',
  staff: '100000000000000402',
  customer: '100000000000000403',
  serverBot: '100000000000000404',
  memberOfTheWeek: '100000000000000405',
};

const R3_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
  raid: {
    ...hubConfig.raid,
    allowVerificationLevelChange: true,
  },
};

const OWNER_ID = '200000000000009501';
const STAFF_ID = '200000000000009502';
const MEMBER_A_ID = '200000000000009503';
const MEMBER_B_ID = '200000000000009504';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_STAFFALERT: STAFF_ALERT_WEBHOOK,
  };
}

describe('Release 3 security review regression tests (T-089 / SR3-01..SR3-06)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('SR3-01 & SR3-02: keeps boolean flags consistent across Owner/Staff/Raid/Welcome and allows Owner read_only_mode recovery', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${OWNER_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: OWNER_ID, username: 'owner' }, roles: [ROLE_IDS.owner] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_A_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_A_ID, username: 'memberA' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: R3_HUB,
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
    const memberSess = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // SR3-01: Owner enables welcome_auto_role and raid_lockdown_verify -> Welcome & Raid immediately observe true
    for (const key of ['welcome_auto_role', 'raid_lockdown_verify']) {
      const putRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/owner/flags/${key}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${ownerSess.sessionId}`,
            'X-CSRF-Token': ownerSess.csrfToken,
          },
          body: JSON.stringify({ value: true }),
        }),
        makeEnv(),
      );
      expect(putRes.status).toBe(200);
    }

    const welcomeRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        headers: { Cookie: `__Host-session=${memberSess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(((await welcomeRes.json()) as { autoRoleEnabled: boolean }).autoRoleEnabled).toBe(true);

    const raidRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid`, {
        headers: { Cookie: `__Host-session=${staffSess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(
      ((await raidRes.json()) as { verificationLevelChangeEnabled: boolean })
        .verificationLevelChangeEnabled,
    ).toBe(true);

    // SR3-01: Staff closes guest chat via raid lockdown -> Staff guest-chat & Owner health BOTH report closed
    const lockRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ action: 'close_guest_chat', reason: 'SR3-01 flag sync check' }),
      }),
      makeEnv(),
    );
    expect(lockRes.status).toBe(200);

    const guestState = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/staff/guest-chat`, {
          headers: { Cookie: `__Host-session=${staffSess.sessionId}` },
        }),
        makeEnv(),
      )
    ).json()) as { closed: boolean };
    expect(guestState.closed).toBe(true);

    const ownerHealth = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/owner/health`, {
          headers: { Cookie: `__Host-session=${ownerSess.sessionId}` },
        }),
        makeEnv(),
      )
    ).json()) as { flags: { guest_chat_closed: boolean } };
    expect(ownerHealth.flags.guest_chat_closed).toBe(true);

    // SR3-02: Owner enables read_only_mode -> regular writes return 503, Staff gets 403 on recovery route, Owner can disable it
    const enableRo = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/flags/read_only_mode`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ value: true }),
      }),
      makeEnv(),
    );
    expect(enableRo.status).toBe(200);

    const blockedWrite = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/welcome`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${memberSess.sessionId}`,
          'X-CSRF-Token': memberSess.csrfToken,
        },
        body: JSON.stringify({ step: 'say_hi', done: true }),
      }),
      makeEnv(),
    );
    expect(blockedWrite.status).toBe(503);

    const staffBlockedRecovery = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/flags/read_only_mode`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ value: false }),
      }),
      makeEnv(),
    );
    expect(staffBlockedRecovery.status).toBe(403);

    const ownerRecover = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/flags/read_only_mode`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
        body: JSON.stringify({ value: false }),
      }),
      makeEnv(),
    );
    expect(ownerRecover.status).toBe(200);
  });

  it('SR3-03 & SR3-06: requires <30m fresh login for Owner writes and raid verification changes, and sends staff alert on verification change', async () => {
    const staleCreatedAt = BASE_NOW - 35 * 60; // 35 min ago (stale for dangerous actions)
    const now = BASE_NOW;
    const webhookCalls: string[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/webhooks/')) {
        webhookCalls.push(url);
        return new Response(JSON.stringify({ id: '300000000000009999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${OWNER_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: OWNER_ID, username: 'owner' }, roles: [ROLE_IDS.owner] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/guilds/${R3_HUB.discord.guildId}`)) {
        return new Response(JSON.stringify({ id: R3_HUB.discord.guildId, verification_level: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    await testEnv.DB.prepare(
      "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('raid_lockdown_verify', 'true', ?1, ?2)",
    )
      .bind(OWNER_ID, now)
      .run();

    const app = createApp({
      hubConfig: R3_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const staleOwnerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: staleCreatedAt,
    });
    const staleStaffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: staleCreatedAt,
    });
    const freshStaffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const staleOwnerFlag = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/flags/guest_chat_closed`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staleOwnerSess.sessionId}`,
          'X-CSRF-Token': staleOwnerSess.csrfToken,
        },
        body: JSON.stringify({ value: true }),
      }),
      makeEnv(),
    );
    expect(staleOwnerFlag.status).toBe(401);

    const staleVerify = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staleStaffSess.sessionId}`,
          'X-CSRF-Token': staleStaffSess.csrfToken,
        },
        body: JSON.stringify({ action: 'raise_verification', reason: 'Stale session test' }),
      }),
      makeEnv(),
    );
    expect(staleVerify.status).toBe(401);

    // Fresh staff session succeeds and dispatches staff alert webhook (SR3-06)
    const freshVerify = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${freshStaffSess.sessionId}`,
          'X-CSRF-Token': freshStaffSess.csrfToken,
        },
        body: JSON.stringify({
          action: 'raise_verification',
          reason: 'Active raid verification escalation',
        }),
      }),
      makeEnv(),
    );
    expect(freshVerify.status).toBe(200);
    expect(webhookCalls).toHaveLength(1);
  });

  it('SR3-04 & SR3-05: exports member-owned reports & welcomeProgress with strict isolation and rate-limits rapid lockdown calls', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `INSERT INTO queue_items (kind, reporter_id, status, body, public_note, created_at, updated_at)
         VALUES ('report', ?1, 'working', 'Member A report', 'Public note A', ?2, ?2)`,
      ).bind(MEMBER_A_ID, now),
      testEnv.DB.prepare(
        `INSERT INTO queue_items (kind, reporter_id, status, body, public_note, created_at, updated_at)
         VALUES ('report', ?1, 'new', 'Member B private report', NULL, ?2, ?2)`,
      ).bind(MEMBER_B_ID, now),
      testEnv.DB.prepare(
        "INSERT INTO welcome_progress (user_id, step, done_at) VALUES (?1, 'read_rules', ?2)",
      ).bind(MEMBER_A_ID, now),
      testEnv.DB.prepare(
        "INSERT INTO welcome_progress (user_id, step, done_at) VALUES (?1, 'say_hi', ?2)",
      ).bind(MEMBER_B_ID, now),
    ]);

    const app = createApp({
      hubConfig: R3_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const memberASess = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${memberASess.sessionId}` },
      }),
      makeEnv(),
    );
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      reports: Array<{ body: string; publicNote: string | null }>;
      welcomeProgress: Array<{ step: string }>;
    };
    expect(exported.reports).toHaveLength(1);
    expect(exported.reports[0]?.body).toBe('Member A report');
    expect(exported.reports[0]?.publicNote).toBe('Public note A');
    expect(exported.welcomeProgress).toHaveLength(1);
    expect(exported.welcomeProgress[0]?.step).toBe('read_rules');

    // SR3-05: 11th lockdown call within 60s returns 429 and records rate_limit_hit
    for (let i = 0; i < 10; i++) {
      const okRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${staffSess.sessionId}`,
            'X-CSRF-Token': staffSess.csrfToken,
          },
          body: JSON.stringify({ action: 'close_guest_chat', reason: `Rate check #${i}` }),
        }),
        makeEnv(),
      );
      expect(okRes.status).toBe(200);
    }
    const limitedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/raid/lockdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ action: 'close_guest_chat', reason: 'Should be rate limited' }),
      }),
      makeEnv(),
    );
    expect(limitedRes.status).toBe(429);

    const rlEvent = await testEnv.DB.prepare(
      "SELECT kind FROM security_events WHERE kind = 'rate_limit_hit' AND user_id = ?1 LIMIT 1",
    )
      .bind(STAFF_ID)
      .first<{ kind: string }>();
    expect(rlEvent?.kind).toBe('rate_limit_hit');
  });
});
