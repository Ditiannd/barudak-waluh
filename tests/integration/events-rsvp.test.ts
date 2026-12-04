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
const PEPPER = 'synthetic_session_pepper_for_tb006_events_rsvp';
const EVENT_ID = '100000000000000501';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
  };
}

describe('Events RSVP routes (TB-006 / BW-06)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('requires authentication and rejects missing/wrong CSRF or cross-origin mutations', async () => {
    const now = 1_765_100_000;
    const app = createApp({ nowSeconds: () => now });

    const unauthGet = await app.request(`${SITE_ORIGIN}/api/events/rsvps`, undefined, makeEnv());
    expect(unauthGet.status).toBe(401);

    const unauthPost = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      { method: 'POST', headers: { Origin: SITE_ORIGIN } },
      makeEnv(),
    );
    expect(unauthPost.status).toBe(401);

    const sess = await createSession(testEnv.DB, {
      userId: '200000000000000501',
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Missing CSRF token -> 403
    const missingCsrf = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
        },
      },
      makeEnv(),
    );
    expect(missingCsrf.status).toBe(403);

    // Cross-origin -> 403
    const badOrigin = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(badOrigin.status).toBe(403);

    // Non-snowflake event ID -> 400
    const badId = await app.request(
      `${SITE_ORIGIN}/api/events/not-a-snowflake/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(badId.status).toBe(400);
  });

  it('stores per-member Ikut RSVPs idempotently, isolates per user, supports leave, and clears on DELETE /api/me', async () => {
    const now = 1_765_100_000;
    const app = createApp({ nowSeconds: () => now });

    const sessA = await createSession(testEnv.DB, {
      userId: '200000000000000511',
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessB = await createSession(testEnv.DB, {
      userId: '200000000000000512',
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Member A joins event
    const joinA1 = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(joinA1.status).toBe(200);
    expect(joinA1.headers.get('cache-control')).toBe('no-store');
    const bodyA1 = (await joinA1.json()) as { joined: boolean; rsvpCount: number };
    expect(bodyA1.joined).toBe(true);
    expect(bodyA1.rsvpCount).toBe(1);

    // Idempotent second join keeps count at 1
    const joinA2 = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(joinA2.status).toBe(200);
    const bodyA2 = (await joinA2.json()) as { rsvpCount: number };
    expect(bodyA2.rsvpCount).toBe(1);

    // Member B joins same event -> count becomes 2
    const joinB = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(joinB.status).toBe(200);
    expect(((await joinB.json()) as { rsvpCount: number }).rsvpCount).toBe(2);

    // Member A lists own RSVPs
    const listA = await app.request(
      `${SITE_ORIGIN}/api/events/rsvps`,
      {
        headers: { Cookie: `__Host-session=${sessA.sessionId}` },
      },
      makeEnv(),
    );
    expect(listA.status).toBe(200);
    expect(listA.headers.get('cache-control')).toBe('private, no-store');
    const listABody = (await listA.json()) as { rsvps: Array<{ eventId: string; status: string }> };
    expect(listABody.rsvps).toHaveLength(1);
    expect(listABody.rsvps[0]?.eventId).toBe(EVENT_ID);

    // Member A leaves event -> count drops to 1
    const leaveA = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(leaveA.status).toBe(200);
    const leaveABody = (await leaveA.json()) as { joined: boolean; rsvpCount: number };
    expect(leaveABody.joined).toBe(false);
    expect(leaveABody.rsvpCount).toBe(1);

    // Member B deletes own data via DELETE /api/me -> Member B's RSVP row is erased too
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

    const remaining = await testEnv.DB.prepare('SELECT COUNT(*) AS c FROM event_rsvps').first<{
      c: number;
    }>();
    expect(Number(remaining?.c ?? -1)).toBe(0);
  });

  it('blocks RSVP writes with 503 when global read_only_mode kill switch is active', async () => {
    const now = 1_765_100_000;
    await testEnv.DB.prepare(
      "INSERT INTO flags (key, value, updated_by, updated_at) VALUES ('read_only_mode', 'true', 'owner', ?)",
    )
      .bind(now)
      .run();

    const sess = await createSession(testEnv.DB, {
      userId: '200000000000000520',
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const app = createApp({ nowSeconds: () => now });
    const res = await app.request(
      `${SITE_ORIGIN}/api/events/${EVENT_ID}/rsvp`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(res.status).toBe(503);
  });
});
