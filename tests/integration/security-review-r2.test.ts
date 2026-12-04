import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { applySecurityHeaders } from '../../apps/api/src/middleware/security-headers';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_r2_security_review';
const BASE_NOW = 1_765_200_000;

const PEEK_HUB = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    peek: '100000000000000888',
  },
  modules: {
    ...hubConfig.modules,
    peek: true,
  },
};

describe('Release 2 security review regression & negative tests (T-089 R2)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('SR2-01: immediately invalidates cached /api/peek snapshot when member revokes peek_messages consent', async () => {
    const now = BASE_NOW;
    const memberId = '200000000000003001';
    const sess = await createSession(testEnv.DB, {
      userId: memberId,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    await testEnv.DB.prepare(
      "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'peek_messages', ?2)",
    )
      .bind(memberId, now - 600)
      .run();

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify([
            {
              id: '100000000000003001',
              content: 'PRIVATE_REVOKE_TEST_TEXT',
              timestamp: new Date((now - 120) * 1000).toISOString(),
              edited_timestamp: null,
              author: {
                id: memberId,
                username: 'member_revoke',
                global_name: 'Member Revoke',
                avatar: null,
              },
              attachments: [],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const app = createApp({
      hubConfig: PEEK_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const envBindings = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_r2_review',
    };

    // Warm /api/peek cache while opted in -> readable message present.
    const beforeRes = await app.request(`${SITE_ORIGIN}/api/peek`, undefined, envBindings);
    expect(beforeRes.status).toBe(200);
    expect(await beforeRes.text()).toContain('PRIVATE_REVOKE_TEST_TEXT');

    // Member revokes peek_messages via POST /api/consent -> cache must be invalidated immediately.
    const revokeRes = await app.request(
      `${SITE_ORIGIN}/api/consent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
        body: JSON.stringify({ scope: 'peek_messages', granted: false }),
      },
      envBindings,
    );
    expect(revokeRes.status).toBe(200);

    // Same timestamp (within 30s TTL): /api/peek must NOT serve stale readable text.
    const afterRes = await app.request(`${SITE_ORIGIN}/api/peek`, undefined, envBindings);
    expect(afterRes.status).toBe(200);
    const afterText = await afterRes.text();
    expect(afterText).not.toContain('PRIVATE_REVOKE_TEST_TEXT');
    expect(afterText).not.toContain('Member Revoke');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('SR2-02: exports strictly the signed-in member own eventRsvps in GET /api/me/export', async () => {
    const now = BASE_NOW;
    const userA = '200000000000003011';
    const userB = '200000000000003012';
    const sessA = await createSession(testEnv.DB, {
      userId: userA,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        "INSERT INTO event_rsvps (event_id, user_id, status, created_at, updated_at) VALUES ('100000000000000501', ?1, 'going', ?2, ?2)",
      ).bind(userA, now),
      testEnv.DB.prepare(
        "INSERT INTO event_rsvps (event_id, user_id, status, created_at, updated_at) VALUES ('100000000000000999', ?1, 'going', ?2, ?2)",
      ).bind(userB, now),
    ]);

    const app = createApp({ nowSeconds: () => now });
    const res = await app.request(
      `${SITE_ORIGIN}/api/me/export`,
      { headers: { Cookie: `__Host-session=${sessA.sessionId}` } },
      { ENVIRONMENT: 'local', DB: testEnv.DB, SESSION_PEPPER: PEPPER },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      eventRsvps: Array<{ eventId: string; status: string }>;
    };
    expect(body.eventRsvps).toHaveLength(1);
    expect(body.eventRsvps[0]?.eventId).toBe('100000000000000501');
  });

  it('SR2-04: sets X-Robots-Tag: noindex on both /dashboard and /en/dashboard', () => {
    const resId = applySecurityHeaders(new Response('ok'), '/dashboard');
    const resEn = applySecurityHeaders(new Response('ok'), '/en/dashboard');
    expect(resId.headers.get('x-robots-tag')).toBe('noindex');
    expect(resEn.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('SR2-05: records rate_limit_hit security_events when RSVP write rate limit is exceeded', async () => {
    const now = BASE_NOW;
    const memberId = '200000000000003020';
    const sess = await createSession(testEnv.DB, {
      userId: memberId,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const app = createApp({ nowSeconds: () => now });
    const envBindings = { ENVIRONMENT: 'local', DB: testEnv.DB, SESSION_PEPPER: PEPPER };

    let lastStatus = 200;
    for (let i = 0; i < 21; i += 1) {
      const res = await app.request(
        `${SITE_ORIGIN}/api/events/100000000000000501/rsvp`,
        {
          method: 'POST',
          headers: {
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${sess.sessionId}`,
            'X-CSRF-Token': sess.csrfToken,
          },
        },
        envBindings,
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    const eventRow = await testEnv.DB.prepare(
      "SELECT kind, user_id FROM security_events WHERE kind = 'rate_limit_hit' AND user_id = ?1",
    )
      .bind(memberId)
      .first<{ kind: string; user_id: string }>();
    expect(eventRow?.kind).toBe('rate_limit_hit');
    expect(eventRow?.user_id).toBe(memberId);
  });
});
