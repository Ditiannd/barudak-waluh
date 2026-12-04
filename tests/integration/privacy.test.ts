import { beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_t012_privacy';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
  };
}

describe('Consent store, member profile, JSON export, and DELETE /api/me (T-012 / N8)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('updates consents and profile accent with CSRF protection and exports only the user own data', async () => {
    const now = 1_765_000_000;
    const userA = '100000000000000401';
    const userB = '100000000000000402';

    const sessA = await createSession(testEnv.DB, {
      userId: userA,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    await createSession(testEnv.DB, {
      userId: userB,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Seed user A and user B rows in appeals and quotes to verify strict per-user scoping.
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        'INSERT INTO appeals (user_id, body, status, created_at) VALUES (?1, ?2, ?3, ?4)',
      ).bind(userA, 'Appeal by A', 'open', now),
      testEnv.DB.prepare(
        'INSERT INTO appeals (user_id, body, status, created_at) VALUES (?1, ?2, ?3, ?4)',
      ).bind(userB, 'Secret appeal by B', 'open', now),
      testEnv.DB.prepare(
        'INSERT INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)',
      ).bind('100000000000001001', '100000000000000010', userA, 'UserA', 'Quote A', now),
      testEnv.DB.prepare(
        'INSERT INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)',
      ).bind('100000000000001002', '100000000000000010', userB, 'UserB', 'Quote B', now),
    ]);

    const app = createApp({ nowSeconds: () => now });
    const envBindings = makeEnv();

    // Unauthenticated GET /api/profile -> 401.
    expect((await app.request(`${SITE_ORIGIN}/api/profile`, undefined, envBindings)).status).toBe(
      401,
    );

    // POST /api/consent rejects missing CSRF -> 403.
    const badCsrf = await app.request(
      `${SITE_ORIGIN}/api/consent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `__Host-session=${sessA.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ scope: 'peek_messages', granted: true }),
      },
      envBindings,
    );
    expect(badCsrf.status).toBe(403);

    // POST /api/consent with valid CSRF -> 200.
    const consentRes = await app.request(
      `${SITE_ORIGIN}/api/consent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `__Host-session=${sessA.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ scope: 'peek_messages', granted: true }),
      },
      envBindings,
    );
    expect(consentRes.status).toBe(200);
    const consentBody = (await consentRes.json()) as {
      ok: boolean;
      consents: Record<string, boolean>;
    };
    expect(consentBody.consents.peek_messages).toBe(true);

    // PUT /api/profile updates accent and consent switches atomically.
    const putProfile = await app.request(
      `${SITE_ORIGIN}/api/profile`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `__Host-session=${sessA.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          accent: 'amber',
          consents: { song_and_game: true, peek_messages: false },
        }),
      },
      envBindings,
    );
    expect(putProfile.status).toBe(200);
    const profileBody = (await putProfile.json()) as {
      accent: string;
      consents: Record<string, boolean>;
    };
    expect(profileBody.accent).toBe('amber');
    expect(profileBody.consents.song_and_game).toBe(true);
    expect(profileBody.consents.peek_messages).toBe(false);

    // GET /api/me/export returns only User A's rows and zero session hashes/CSRF tokens.
    const exportRes = await app.request(
      `${SITE_ORIGIN}/api/me/export`,
      { headers: { Cookie: `__Host-session=${sessA.sessionId}` } },
      envBindings,
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('cache-control')).toBe('private, no-store');
    expect(exportRes.headers.get('content-disposition')).toContain('barudak-waluh-data.json');
    const exportText = await exportRes.text();
    expect(exportText).not.toContain('Secret appeal by B');
    expect(exportText).not.toContain('Quote B');
    expect(exportText).not.toContain(sessA.csrfToken);
    expect(exportText).not.toContain(sessA.idHash);

    const exportJson = JSON.parse(exportText) as {
      userId: string;
      profile: { accent: string };
      consents: Record<string, boolean>;
      appeals: Array<{ body: string }>;
      quotes: Array<{ content: string }>;
      activeSessionCount: number;
    };
    expect(exportJson.userId).toBe(userA);
    expect(exportJson.profile.accent).toBe('amber');
    expect(exportJson.consents.song_and_game).toBe(true);
    expect(exportJson.appeals.map((a) => a.body)).toEqual(['Appeal by A']);
    expect(exportJson.quotes.map((q) => q.content)).toEqual(['Quote A']);
    expect(exportJson.activeSessionCount).toBe(1);
  });

  it('requires fresh login for DELETE /api/me and removes every row owned by the user without touching other users', async () => {
    let now = 1_765_000_000;
    const userA = '100000000000000501';
    const userB = '100000000000000502';

    const sessA = await createSession(testEnv.DB, {
      userId: userA,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessB = await createSession(testEnv.DB, {
      userId: userB,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        'INSERT INTO profiles (user_id, accent, updated_at) VALUES (?1, ?2, ?3)',
      ).bind(userA, 'green', now),
      testEnv.DB.prepare(
        'INSERT INTO profiles (user_id, accent, updated_at) VALUES (?1, ?2, ?3)',
      ).bind(userB, 'charcoal', now),
      testEnv.DB.prepare(
        'INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, ?2, ?3)',
      ).bind(userA, 'booster_wall', now),
      testEnv.DB.prepare(
        'INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, ?2, ?3)',
      ).bind(userB, 'booster_wall', now),
      testEnv.DB.prepare(
        'INSERT INTO appeals (user_id, body, status, created_at) VALUES (?1, ?2, ?3, ?4)',
      ).bind(userA, 'Appeal A', 'open', now),
      testEnv.DB.prepare(
        'INSERT INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)',
      ).bind('100000000000002001', '100000000000000010', userA, 'UserA', 'Quote A', now),
    ]);

    const app = createApp({ nowSeconds: () => now });
    const envBindings = makeEnv();

    // After 31 minutes: DELETE /api/me must reject with 401 (fresh login required).
    now += 31 * 60;
    const staleDelete = await app.request(
      `${SITE_ORIGIN}/api/me`,
      {
        method: 'DELETE',
        headers: {
          Cookie: `__Host-session=${sessA.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': sessA.csrfToken,
        },
      },
      envBindings,
    );
    expect(staleDelete.status).toBe(401);

    // Fresh session -> DELETE /api/me removes all rows for User A, logs audit_log, preserves User B.
    const freshA = await createSession(testEnv.DB, {
      userId: userA,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const okDelete = await app.request(
      `${SITE_ORIGIN}/api/me`,
      {
        method: 'DELETE',
        headers: {
          Cookie: `__Host-session=${freshA.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': freshA.csrfToken,
        },
      },
      envBindings,
    );
    expect(okDelete.status).toBe(200);
    const delBody = (await okDelete.json()) as {
      ok: boolean;
      deleted: {
        consents: number;
        profiles: number;
        appeals: number;
        quotes: number;
        sessions: number;
      };
    };
    expect(delBody).toEqual({
      ok: true,
      deleted: { consents: 1, profiles: 1, appeals: 1, quotes: 1, sessions: 2 },
    });

    // User A has zero remaining rows anywhere; User B is untouched!
    const remainingA = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?1',
    )
      .bind(userA)
      .first<{ n: number }>();
    expect(remainingA?.n).toBe(0);

    const profileB = await app.request(
      `${SITE_ORIGIN}/api/profile`,
      { headers: { Cookie: `__Host-session=${sessB.sessionId}` } },
      envBindings,
    );
    expect(profileB.status).toBe(200);

    const audit = await testEnv.DB.prepare(
      "SELECT actor_id, action FROM audit_log WHERE action = 'member_data_deleted'",
    ).first<{ actor_id: string; action: string }>();
    expect(audit).toEqual({ actor_id: userA, action: 'member_data_deleted' });
  });
});
