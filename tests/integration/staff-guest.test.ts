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
const PEPPER = 'synthetic_session_pepper_for_tb010_staff_guest';
const BOT_TOKEN = 'synthetic_bot_token_for_tb010_staff_guest';
const BASE_NOW = 1_765_500_000;
const LOBBY_ID = '100000000000000777';

const ROLE_IDS = {
  owner: '100000000000000101',
  staff: '100000000000000102',
  customer: '100000000000000103',
  serverBot: '100000000000000104',
  memberOfTheWeek: '100000000000000105',
};

const STAFF_HUB = {
  ...hubConfig,
  channels: {
    ...hubConfig.channels,
    lobby: LOBBY_ID,
  },
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
};

const STAFF_ID = '200000000000007001';
const MEMBER_ID = '200000000000007002';
const GUEST_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const MSG_ID = '300000000000007001';

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Staff guest-chat moderation endpoints (TB-010 / BW-11)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('denies non-staff, toggles guest_chat_closed, mutes guest sessions, deletes messages, and writes audit_log rows', async () => {
    const now = BASE_NOW;
    const deletedDiscordPaths: string[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff1' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'GET' && url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'member1' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'DELETE' && url.includes(`/channels/${LOBBY_ID}/messages/`)) {
        deletedDiscordPaths.push(url);
        return new Response(null, { status: 204 });
      }
      return new Response('not found', { status: 404 });
    });

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        'INSERT INTO guest_messages (message_id, session_hash, nickname, created_at) VALUES (?1, ?2, ?3, ?4)',
      ).bind(MSG_ID, GUEST_HASH, 'Raka', now - 60),
      testEnv.DB.prepare(
        'INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds) VALUES (?1, ?2, ?3, 4)',
      ).bind(`guest:thread:${LOBBY_ID}`, '{"messages":[]}', now),
    ]);

    const app = createApp({
      hubConfig: STAFF_HUB,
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
    const memberSess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // Non-staff denied with 403
    const denied = await app.request(
      `${SITE_ORIGIN}/api/staff/guest-chat`,
      { headers: { Cookie: `__Host-session=${memberSess.sessionId}` } },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    // Staff toggles guest chat closed -> 200 + audit_log + flag_changed
    const closeRes = await app.request(
      `${SITE_ORIGIN}/api/staff/guest-chat`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ closed: true }),
      },
      makeEnv(),
    );
    expect(closeRes.status).toBe(200);
    expect(((await closeRes.json()) as { closed: boolean }).closed).toBe(true);

    // Staff mutes guest session for 1h -> 200 + guest_mutes row
    const muteRes = await app.request(
      `${SITE_ORIGIN}/api/staff/guests/${GUEST_HASH}/mute`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ duration: '1h' }),
      },
      makeEnv(),
    );
    expect(muteRes.status).toBe(200);

    // GET /api/staff/guest-chat reflects closed=true and muted=true
    const stateRes = await app.request(
      `${SITE_ORIGIN}/api/staff/guest-chat`,
      { headers: { Cookie: `__Host-session=${staffSess.sessionId}` } },
      makeEnv(),
    );
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as {
      closed: boolean;
      messages: Array<{ messageId: string; muted: boolean }>;
    };
    expect(stateBody.closed).toBe(true);
    expect(stateBody.messages).toHaveLength(1);
    expect(stateBody.messages[0]?.muted).toBe(true);

    // Staff deletes guest message -> Discord DELETE called + D1 row & thread cache removed
    const delRes = await app.request(
      `${SITE_ORIGIN}/api/staff/messages/${MSG_ID}/delete`,
      {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
      },
      makeEnv(),
    );
    expect(delRes.status).toBe(200);
    expect(deletedDiscordPaths).toHaveLength(1);

    const remainingMsg = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS c FROM guest_messages',
    ).first<{
      c: number;
    }>();
    expect(Number(remainingMsg?.c ?? -1)).toBe(0);

    const remainingCache = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS c FROM cache_entries WHERE key = ?1',
    )
      .bind(`guest:thread:${LOBBY_ID}`)
      .first<{ c: number }>();
    expect(Number(remainingCache?.c ?? -1)).toBe(0);

    const auditCount = await testEnv.DB.prepare('SELECT COUNT(*) AS c FROM audit_log').first<{
      c: number;
    }>();
    expect(Number(auditCount?.c ?? 0)).toBe(3);
  });
});
