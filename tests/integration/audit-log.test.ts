import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { AuditLogResponseSchema, type AuditLogResponse } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { recordAuditLog } from '../../apps/api/src/lib/audit';
import { AUDIT_LOG_RATE_LIMIT_PER_MIN } from '../../apps/api/src/routes/audit-log';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.dpdns.org';
const PEPPER = 'synthetic_session_pepper_for_t052_audit';
const BOT_TOKEN = 'synthetic_bot_token_for_t052_audit';
const BASE_NOW = 1_765_400_000;

const ROLE_IDS = {
  owner: '100000000000000201',
  staff: '100000000000000202',
  customer: '100000000000000203',
  serverBot: '100000000000000204',
  memberOfTheWeek: '100000000000000205',
};

const OWNER_ID = '200000000000006001';
const STAFF_ID = '200000000000006002';
const MEMBER_ID = '200000000000006003';
const TARGET_A = '200000000000006010';
const TARGET_B = '200000000000006011';

const AUDIT_HUB = {
  ...hubConfig,
  site: {
    ...hubConfig.site,
    url: SITE_ORIGIN,
  },
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
  modules: {
    ...hubConfig.modules,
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

function makeDiscordMock(rolesByUser: Record<string, string[]>) {
  return vi.fn<typeof fetch>(async (input) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const match = /\/members\/(\d{17,20})$/.exec(url);
    const uid = match?.[1];
    if (uid && rolesByUser[uid]) {
      return new Response(
        JSON.stringify({ user: { id: uid, username: `user_${uid}` }, roles: rolesByUser[uid] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  });
}

describe('GET /api/mod/audit (T-052 / H4)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('rejects unauthenticated requests (401), non-staff members (403), demoted staff after 60s cache TTL, and returns 404 when modules.dashboard is disabled', async () => {
    let now = BASE_NOW;
    const rolesByUser: Record<string, string[]> = {
      [OWNER_ID]: [ROLE_IDS.owner],
      [STAFF_ID]: [ROLE_IDS.staff],
      [MEMBER_ID]: [ROLE_IDS.customer],
    };

    const app = createApp({
      hubConfig: AUDIT_HUB,
      fetchFn: makeDiscordMock(rolesByUser),
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // 1. Unauthenticated -> 401
    const unauth = await app.request(`${SITE_ORIGIN}/api/mod/audit`, {}, makeEnv());
    expect(unauth.status).toBe(401);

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
    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 2. Non-staff member -> 403
    const deniedMember = await app.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${memberSess.sessionId}` } },
      makeEnv(),
    );
    expect(deniedMember.status).toBe(403);

    // 3. Staff -> 200 with Cache-Control: private, no-store
    const allowedStaff = await app.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(allowedStaff.status).toBe(200);
    expect(allowedStaff.headers.get('cache-control')).toBe('private, no-store');

    // 4. Owner -> 200
    const allowedOwner = await app.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(allowedOwner.status).toBe(200);

    // 5. Demote staff on Discord; after 60s role cache expires -> 403
    rolesByUser[STAFF_ID] = [ROLE_IDS.customer];
    now += 61;
    const demoted = await app.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(demoted.status).toBe(403);

    // 6. Disabled dashboard module -> 404 (route not mounted)
    const disabledApp = createApp({
      hubConfig: {
        ...AUDIT_HUB,
        modules: { ...AUDIT_HUB.modules, dashboard: false },
      },
      fetchFn: makeDiscordMock(rolesByUser),
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const disabledRes = await disabledApp.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${ownerSess.sessionId}` } },
      makeEnv(),
    );
    expect(disabledRes.status).toBe(404);
  });

  it('supports pagination, filtering by action/actorId/targetId, rejects malformed queries, and redacts sensitive detail rows', async () => {
    const now = BASE_NOW;
    const rolesByUser: Record<string, string[]> = {
      [OWNER_ID]: [ROLE_IDS.owner],
      [STAFF_ID]: [ROLE_IDS.staff],
    };

    const app = createApp({
      hubConfig: AUDIT_HUB,
      fetchFn: makeDiscordMock(rolesByUser),
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Seed 5 audit rows with different actions, actors, targets, and timestamps
    await recordAuditLog({
      db: testEnv.DB,
      actorId: STAFF_ID,
      action: 'mod_timeout',
      target: TARGET_A,
      detail: { reason: 'Spam di #chat-su', durationSeconds: 600 },
      nowSeconds: () => now - 500,
    });
    await recordAuditLog({
      db: testEnv.DB,
      actorId: STAFF_ID,
      action: 'mod_kick',
      target: TARGET_B,
      detail: { reason: 'Pelanggaran berulang' },
      nowSeconds: () => now - 400,
    });
    await recordAuditLog({
      db: testEnv.DB,
      actorId: OWNER_ID,
      action: 'owner_flag_updated',
      target: 'guest_chat_closed',
      detail: { value: true },
      nowSeconds: () => now - 300,
    });
    await recordAuditLog({
      db: testEnv.DB,
      actorId: OWNER_ID,
      action: 'mod_timeout',
      target: TARGET_A,
      detail: { reason: 'Lanjutan spam', durationSeconds: 1200 },
      nowSeconds: () => now - 200,
    });

    // Direct raw insert containing sensitive values to prove defence-in-depth read redaction
    const syntheticWebhook = [
      'https://discord.com/api',
      'webhooks',
      '100000000000000009',
      'synthetic_test_only_hook',
    ].join('/');
    await testEnv.DB.prepare(
      'INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5)',
    )
      .bind(
        'scheduler',
        'giveaway_drawn',
        '77',
        JSON.stringify({
          winners: 1,
          secret: 'synthetic_raw_secret_val',
          email: 'hidden@example.test',
          note: `hook ${syntheticWebhook} from 203.0.113.10`,
        }),
        now - 100,
      )
      .run();

    const fetchAudit = (queryString = '') =>
      app.request(
        `${SITE_ORIGIN}/api/mod/audit${queryString}`,
        { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
        makeEnv(),
      );

    // Page 1, limit 2 -> newest 2 entries (`giveaway_drawn`, then owner `mod_timeout`)
    const page1Res = await fetchAudit('?page=1&limit=2');
    expect(page1Res.status).toBe(200);
    const page1 = AuditLogResponseSchema.parse(await page1Res.json());
    expect(page1.entries).toHaveLength(2);
    expect(page1.entries[0]?.action).toBe('giveaway_drawn');
    expect(page1.entries[0]?.actorId).toBe('scheduler');
    expect(page1.entries[1]?.action).toBe('mod_timeout');
    expect(page1.entries[1]?.actorId).toBe(OWNER_ID);
    expect(page1.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasPrev: false,
      hasNext: true,
    });
    expect(page1.availableActions).toEqual([
      'giveaway_drawn',
      'mod_kick',
      'mod_timeout',
      'owner_flag_updated',
    ]);

    // Verify defence-in-depth redaction on raw row
    const serializedEntry0 = JSON.stringify(page1.entries[0]?.details);
    expect(serializedEntry0).not.toContain('synthetic_raw_secret_val');
    expect(serializedEntry0).not.toContain('hidden@example.test');
    expect(serializedEntry0).not.toContain('synthetic_test_only_hook');
    expect(serializedEntry0).not.toContain('203.0.113.10');
    expect(page1.entries[0]?.details?.winners).toBe(1);

    // Page 3, limit 2 -> oldest 1 entry
    const page3Res = await fetchAudit('?page=3&limit=2');
    expect(page3Res.status).toBe(200);
    const page3 = AuditLogResponseSchema.parse(await page3Res.json());
    expect(page3.entries).toHaveLength(1);
    expect(page3.entries[0]?.action).toBe('mod_timeout');
    expect(page3.entries[0]?.actorId).toBe(STAFF_ID);
    expect(page3.pagination.hasPrev).toBe(true);
    expect(page3.pagination.hasNext).toBe(false);

    // Filter by action
    const byActionRes = await fetchAudit('?action=mod_timeout');
    expect(byActionRes.status).toBe(200);
    const byAction = (await byActionRes.json()) as AuditLogResponse;
    expect(byAction.entries).toHaveLength(2);
    expect(byAction.entries.every((e) => e.action === 'mod_timeout')).toBe(true);

    // Filter by actorId + action combined
    const byActorAndActionRes = await fetchAudit(`?action=mod_timeout&actorId=${STAFF_ID}`);
    expect(byActorAndActionRes.status).toBe(200);
    const byActorAndAction = (await byActorAndActionRes.json()) as AuditLogResponse;
    expect(byActorAndAction.entries).toHaveLength(1);
    expect(byActorAndAction.entries[0]?.actorId).toBe(STAFF_ID);
    expect(byActorAndAction.entries[0]?.target).toBe(TARGET_A);

    // Filter by targetId
    const byTargetRes = await fetchAudit(`?targetId=${TARGET_B}`);
    expect(byTargetRes.status).toBe(200);
    const byTarget = (await byTargetRes.json()) as AuditLogResponse;
    expect(byTarget.entries).toHaveLength(1);
    expect(byTarget.entries[0]?.action).toBe('mod_kick');

    // Invalid query params -> 400 BAD_REQUEST
    expect((await fetchAudit('?limit=51')).status).toBe(400);
    expect((await fetchAudit('?page=0')).status).toBe(400);
    expect((await fetchAudit('?actorId=bad')).status).toBe(400);
    expect((await fetchAudit('?unknown=1')).status).toBe(400);
  });

  it('enforces 30/min/user rate limit and logs rate_limit_hit security event on 429', async () => {
    const now = BASE_NOW;
    const rolesByUser: Record<string, string[]> = {
      [STAFF_ID]: [ROLE_IDS.staff],
    };

    const app = createApp({
      hubConfig: AUDIT_HUB,
      fetchFn: makeDiscordMock(rolesByUser),
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    for (let i = 0; i < AUDIT_LOG_RATE_LIMIT_PER_MIN; i += 1) {
      const res = await app.request(
        `${SITE_ORIGIN}/api/mod/audit`,
        { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
        makeEnv(),
      );
      expect(res.status).toBe(200);
    }

    // 31st request within the same minute -> 429 RATE_LIMITED with Retry-After
    const blocked = await app.request(
      `${SITE_ORIGIN}/api/mod/audit`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    const secRow = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE kind = 'rate_limit_hit' AND user_id = ?1",
    )
      .bind(STAFF_ID)
      .first<{ c: number }>();
    expect(Number(secRow?.c ?? 0)).toBe(1);
  });
});
