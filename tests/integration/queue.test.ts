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
const PEPPER = 'synthetic_session_pepper_for_t029_queue';
const BOT_TOKEN = 'synthetic_bot_token_for_t029_queue';
const BASE_NOW = 1_765_400_000;

const ROLE_IDS = {
  owner: '100000000000000101',
  staff: '100000000000000102',
  customer: '100000000000000103',
  serverBot: '100000000000000104',
  memberOfTheWeek: '100000000000000105',
};

const QUEUE_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
};

const STAFF_ID = '200000000000006001';
const MEMBER_A = '200000000000006002';
const MEMBER_B = '200000000000006003';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Ban appeals, reports, staff queue, and member report status (T-029 / TB-022)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces one open appeal per user, isolates /api/my/reports, gates staff queue, and exposes public staff note', async () => {
    const now = BASE_NOW;
    const rolesByUser: Record<string, string[]> = {
      [STAFF_ID]: [ROLE_IDS.staff],
      [MEMBER_A]: [ROLE_IDS.customer],
      [MEMBER_B]: [ROLE_IDS.customer],
    };

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const uid = url.split('/members/')[1] ?? '';
      return new Response(
        JSON.stringify({ user: { id: uid, username: `u_${uid}` }, roles: rolesByUser[uid] ?? [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const app = createApp({
      hubConfig: QUEUE_HUB,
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
    const sessA = await createSession(testEnv.DB, {
      userId: MEMBER_A,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessB = await createSession(testEnv.DB, {
      userId: MEMBER_B,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Member A submits an appeal -> 201
    const appeal1 = await app.request(
      `${SITE_ORIGIN}/api/appeals`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ body: 'Mohon tinjau ulang ban akun saya minggu lalu.' }),
      },
      makeEnv(),
    );
    expect(appeal1.status).toBe(201);
    const createdAppeal = (await appeal1.json()) as { id: number; kind: string; status: string };
    expect(createdAppeal.kind).toBe('appeal');
    expect(createdAppeal.status).toBe('new');

    // Member A tries to submit a second open appeal -> 409 (one open appeal per user!)
    const appealDup = await app.request(
      `${SITE_ORIGIN}/api/appeals`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ body: 'Banding kedua saat banding pertama masih dibuka.' }),
      },
      makeEnv(),
    );
    expect(appealDup.status).toBe(409);

    // Member B submits a report -> 201
    const reportB = await app.request(
      `${SITE_ORIGIN}/api/reports`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({
          kind: 'report',
          body: 'Ada akun spam di channel ruang tamu.',
        }),
      },
      makeEnv(),
    );
    expect(reportB.status).toBe(201);

    // Non-staff denied access to /api/staff/queue -> 403
    const memberQueueRes = await app.request(
      `${SITE_ORIGIN}/api/staff/queue`,
      { headers: { Cookie: `__Host-session=${sessA.sessionId}` } },
      makeEnv(),
    );
    expect(memberQueueRes.status).toBe(403);

    // Staff lists queue -> sees both items
    const staffQueueRes = await app.request(
      `${SITE_ORIGIN}/api/staff/queue`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(staffQueueRes.status).toBe(200);
    const queueBody = (await staffQueueRes.json()) as { items: Array<{ id: number }> };
    expect(queueBody.items).toHaveLength(2);

    // Staff updates Member A's appeal to `done` with a public note
    const patchRes = await app.request(
      `${SITE_ORIGIN}/api/staff/queue/${createdAppeal.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          status: 'done',
          assigneeId: STAFF_ID,
          publicNote: 'Banding disetujui. Akun kamu sudah dibuka kembali.',
        }),
      },
      makeEnv(),
    );
    expect(patchRes.status).toBe(200);

    // Member A checks /api/my/reports -> sees ONLY their own appeal with status `done` and public note
    const myReportsA = await app.request(
      `${SITE_ORIGIN}/api/my/reports`,
      { headers: { Cookie: `__Host-session=${sessA.sessionId}` } },
      makeEnv(),
    );
    expect(myReportsA.status).toBe(200);
    const myReportsABody = (await myReportsA.json()) as {
      items: Array<{ id: number; status: string; publicNote: string | null }>;
    };
    expect(myReportsABody.items).toHaveLength(1);
    expect(myReportsABody.items[0]?.status).toBe('done');
    expect(myReportsABody.items[0]?.publicNote).toBe(
      'Banding disetujui. Akun kamu sudah dibuka kembali.',
    );

    // Now that first appeal is `done`, Member A is allowed to submit a new appeal -> 201
    const appealAfterDone = await app.request(
      `${SITE_ORIGIN}/api/appeals`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ body: 'Banding baru setelah kasus sebelumnya selesai.' }),
      },
      makeEnv(),
    );
    expect(appealAfterDone.status).toBe(201);

    // DELETE /api/me clears Member B's queue_items too
    const delB = await app.request(
      `${SITE_ORIGIN}/api/me`,
      {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(delB.status).toBe(200);
    const remainingB = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS c FROM queue_items WHERE reporter_id = ?1',
    )
      .bind(MEMBER_B)
      .first<{ c: number }>();
    expect(Number(remainingB?.c ?? -1)).toBe(0);
  });
});
