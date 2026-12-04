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
const PEPPER = 'synthetic_session_pepper_for_t027_t028_mod';
const BOT_TOKEN = 'synthetic_bot_token_for_t027_t028_mod';
const BASE_NOW = 1_765_300_000;

const ROLE_IDS = {
  owner: '100000000000000101',
  staff: '100000000000000102',
  customer: '100000000000000103',
  serverBot: '100000000000000104',
  memberOfTheWeek: '100000000000000105',
};

const MOD_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
    staffCanBan: false,
  },
};

const OWNER_ID = '200000000000005001';
const STAFF_ID = '200000000000005002';
const STAFF2_ID = '200000000000005003';
const MEMBER_ID = '200000000000005004';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Moderation gate (T-027 / H1) and audited moderation actions (T-028 / H2)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('T-027: blocks non-moderators with 403 and revokes access after 60s role cache expires', async () => {
    let now = BASE_NOW;
    let staffStillHasRole = true;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'member1' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: STAFF_ID, username: 'staff1' },
            roles: staffStillHasRole ? [ROLE_IDS.staff] : [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: MOD_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const memberSess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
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

    // Non-moderator gets 403 immediately
    const deniedMember = await app.request(
      `${SITE_ORIGIN}/api/staff/mod-actions`,
      { headers: { Cookie: `__Host-session=${memberSess.sessionId}` } },
      makeEnv(),
    );
    expect(deniedMember.status).toBe(403);

    // Active staff gets 200
    const allowedStaff = await app.request(
      `${SITE_ORIGIN}/api/staff/mod-actions`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(allowedStaff.status).toBe(200);
    expect(allowedStaff.headers.get('cache-control')).toBe('private, no-store');

    // Demote staff on Discord -> after 60s cache TTL expires, access is denied with 403!
    staffStillHasRole = false;
    now += 61;
    const demotedStaff = await app.request(
      `${SITE_ORIGIN}/api/staff/mod-actions`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(demotedStaff.status).toBe(403);
  });

  it('T-028: enforces hierarchy/self/owner/ban guards, requires fresh login for ban, calls Discord with X-Audit-Log-Reason, and writes mod_actions + audit_log', async () => {
    let now = BASE_NOW;
    const capturedCalls: Array<{
      method: string;
      url: string;
      reasonHeader: string | null;
      body: string | null;
    }> = [];

    const rolesByUser: Record<string, string[]> = {
      [OWNER_ID]: [ROLE_IDS.owner],
      [STAFF_ID]: [ROLE_IDS.staff],
      [STAFF2_ID]: [ROLE_IDS.staff],
      [MEMBER_ID]: [ROLE_IDS.customer],
    };

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.includes('/members/')) {
        const uid = url.split('/members/')[1] ?? '';
        const roles = rolesByUser[uid];
        if (roles) {
          return new Response(JSON.stringify({ user: { id: uid, username: `u_${uid}` }, roles }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      }
      const headers = new Headers(init?.headers);
      capturedCalls.push({
        method,
        url,
        reasonHeader: headers.get('X-Audit-Log-Reason'),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      if (method === 'PATCH') {
        return new Response(JSON.stringify({ user: { id: MEMBER_ID } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });

    const app = createApp({
      hubConfig: MOD_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const postAction = (
      sess: { sessionId: string; csrfToken: string },
      body: Record<string, unknown>,
    ) =>
      app.request(
        `${SITE_ORIGIN}/api/staff/mod-actions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${sess.sessionId}`,
            'X-CSRF-Token': sess.csrfToken,
          },
          body: JSON.stringify(body),
        },
        makeEnv(),
      );

    // 1. Self-action blocked (403)
    expect(
      (await postAction(staffSess, { targetUserId: STAFF_ID, action: 'kick', reason: 'Self test' }))
        .status,
    ).toBe(403);
    // 2. Staff on Owner blocked (403)
    expect(
      (await postAction(staffSess, { targetUserId: OWNER_ID, action: 'kick', reason: 'On owner' }))
        .status,
    ).toBe(403);
    // 3. Staff on Staff blocked (403)
    expect(
      (await postAction(staffSess, { targetUserId: STAFF2_ID, action: 'kick', reason: 'On peer' }))
        .status,
    ).toBe(403);
    // 4. Staff ban blocked when staffCanBan=false (403)
    expect(
      (await postAction(staffSess, { targetUserId: MEMBER_ID, action: 'ban', reason: 'Staff ban' }))
        .status,
    ).toBe(403);
    expect(capturedCalls).toHaveLength(0);

    // 5. Staff timeout on member succeeds (201) + sends PATCH with communication_disabled_until & X-Audit-Log-Reason (NO allowed_mentions!)
    const timeoutRes = await postAction(staffSess, {
      targetUserId: MEMBER_ID,
      action: 'timeout',
      reason: 'Spam berulang di #chat-su',
      durationSeconds: 600,
    });
    expect(timeoutRes.status).toBe(201);
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.method).toBe('PATCH');
    expect(capturedCalls[0]?.reasonHeader).toContain('Spam');
    expect(capturedCalls[0]?.body).toContain('communication_disabled_until');
    expect(capturedCalls[0]?.body).not.toContain('allowed_mentions');

    // 6. Staff kick on member succeeds (201) -> DELETE /guilds/.../members/...
    const kickRes = await postAction(staffSess, {
      targetUserId: MEMBER_ID,
      action: 'kick',
      reason: 'Pelanggaran berulang',
    });
    expect(kickRes.status).toBe(201);
    expect(capturedCalls[1]?.method).toBe('DELETE');

    // 7. Owner ban succeeds with fresh session (201) -> PUT /guilds/.../bans/...
    const banRes = await postAction(ownerSess, {
      targetUserId: MEMBER_ID,
      action: 'ban',
      reason: 'Link phishing',
      deleteMessageSeconds: 3600,
    });
    expect(banRes.status).toBe(201);
    expect(capturedCalls[2]?.method).toBe('PUT');
    expect(capturedCalls[2]?.body).toContain('"delete_message_seconds":3600');

    // 8. Owner ban with stale session (> 30 min) -> 401 fresh login required
    now += 31 * 60;
    const staleBanRes = await postAction(ownerSess, {
      targetUserId: MEMBER_ID,
      action: 'ban',
      reason: 'Stale session ban',
    });
    expect(staleBanRes.status).toBe(401);

    // 9. Verify mod_actions, audit_log, and GET /api/staff/mod-actions?targetUserId=...
    const modCount = await testEnv.DB.prepare('SELECT COUNT(*) AS c FROM mod_actions').first<{
      c: number;
    }>();
    expect(Number(modCount?.c ?? 0)).toBe(3);

    const auditCount = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM audit_log WHERE action LIKE 'mod_%'",
    ).first<{ c: number }>();
    expect(Number(auditCount?.c ?? 0)).toBe(3);

    const listRes = await app.request(
      `${SITE_ORIGIN}/api/staff/mod-actions?targetUserId=${MEMBER_ID}`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { actions: Array<{ action: string }> };
    expect(listBody.actions).toHaveLength(3);
  });
});
