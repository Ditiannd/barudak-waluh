import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import {
  assertCanModerateTarget,
  assertResourceOwnership,
  requireAuthorizedUser,
} from '../../apps/api/src/auth/guards';
import { createSession, hmacSha256Hex } from '../../apps/api/src/auth/sessions';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const REDIRECT_URI = `${SITE_ORIGIN}/auth/callback`;
const PEPPER = 'synthetic_session_pepper_for_t082_negative_tests';
const OWNER_ROLE_ID = '100000000000000901';
const STAFF_ROLE_ID = '100000000000000902';

const TEST_CONFIG = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: {
      ...hubConfig.discord.roleIds,
      owner: OWNER_ROLE_ID,
      staff: STAFF_ROLE_ID,
    },
    staffCanBan: false,
  },
};

function makeAuthEnv(overrides: Record<string, unknown> = {}) {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_t082',
    DISCORD_CLIENT_ID: '100000000000000777',
    DISCORD_CLIENT_SECRET: 'synthetic_client_secret_for_t082',
    OAUTH_REDIRECT_URI: REDIRECT_URI,
    SESSION_PEPPER: PEPPER,
    ...overrides,
  };
}

function extractCookieValue(headers: Headers, cookieName: string): string | null {
  const raw = headers.getSetCookie ? headers.getSetCookie() : [headers.get('set-cookie') ?? ''];
  for (const header of raw) {
    const prefix = `${cookieName}=`;
    if (header.startsWith(prefix)) {
      const semi = header.indexOf(';');
      return semi === -1 ? header.slice(prefix.length) : header.slice(prefix.length, semi);
    }
  }
  return null;
}

describe('Auth hardening & adversarial negative test suite (T-082 / SECURITY.md §14)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('rejects missing PKCE verifier, wrong/wildcard/cross-origin redirect URI, and hostile return_to', async () => {
    const now = 1_764_900_000;
    const tokenCalls = vi.fn();
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/oauth2/token')) {
        tokenCalls();
      }
      return new Response('unexpected', { status: 500 });
    });

    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // 1. Wildcard, non-callback path, and plain HTTP redirect URIs fail closed with 503.
    for (const badUri of [
      'https://barudakwaluh.netlify.app/auth/*',
      'https://barudakwaluh.netlify.app/evil',
      'https://barudakwaluh.netlify.app/auth/callback?next=evil',
      'http://barudakwaluh.netlify.app/auth/callback',
    ]) {
      const res = await app.request(
        `${SITE_ORIGIN}/auth/login`,
        undefined,
        makeAuthEnv({ OAUTH_REDIRECT_URI: badUri }),
      );
      expect(res.status, `Expected 503 for bad redirect URI ${badUri}`).toBe(503);
    }

    // 2. Hostile return_to open-redirect falls back safely to /dashboard in oauth_states.
    const loginRes = await app.request(
      `${SITE_ORIGIN}/auth/login?return_to=//evil.example/steal`,
      undefined,
      makeAuthEnv(),
    );
    expect(loginRes.status).toBe(302);
    const stateRow = await testEnv.DB.prepare('SELECT return_to FROM oauth_states').first<{
      return_to: string;
    }>();
    expect(stateRow?.return_to).toBe('/dashboard');

    // 3. Corrupted/missing PKCE code_verifier in oauth_states -> 403 and zero token exchange!
    const syntheticState = 'synthetic_state_missing_pkce_1234';
    const stateHash = await hmacSha256Hex(PEPPER, syntheticState);
    await testEnv.DB.prepare(
      `INSERT INTO oauth_states (state_hash, code_verifier, return_to, created_at, expires_at)
       VALUES (?1, '', '/dashboard', ?2, ?3)`,
    )
      .bind(stateHash, now, now + 600)
      .run();

    const missingPkceRes = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=c1&state=${syntheticState}&iss=${encodeURIComponent('https://discord.com')}`,
      { headers: { Cookie: `__Host-oauth=${syntheticState}` } },
      makeAuthEnv(),
    );
    expect(missingPkceRes.status).toBe(403);
    expect(tokenCalls).not.toHaveBeenCalled();

    const anomaly = await testEnv.DB.prepare(
      "SELECT detail FROM security_events WHERE kind = 'callback_anomaly' ORDER BY id DESC LIMIT 1",
    ).first<{ detail: string }>();
    expect(anomaly?.detail).toContain('missing_pkce_verifier');
  });

  it('defends against session fixation by rejecting unknown cookies and rotating pre-login sessions on callback', async () => {
    const now = 1_764_900_000;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'synthetic_access_token_fixation',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'identify guilds.members.read',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/oauth2/token/revoke')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.endsWith('/users/@me')) {
        return new Response(JSON.stringify({ id: '100000000000000301', username: 'victim_user' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/member')) {
        return new Response(
          JSON.stringify({
            user: { id: '100000000000000301', username: 'victim_user' },
            roles: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const authEnv = makeAuthEnv();

    // 1. Client-invented session cookie is rejected (401).
    const forgedMe = await app.request(
      `${SITE_ORIGIN}/api/me`,
      { headers: { Cookie: '__Host-session=attacker_fixed_session_id_12345678901234567890' } },
      authEnv,
    );
    expect(forgedMe.status).toBe(401);

    // 2. Pre-existing valid session carried into /auth/callback is revoked and rotated to a new ID.
    const prior = await createSession(testEnv.DB, {
      userId: '100000000000000999',
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const loginRes = await app.request(`${SITE_ORIGIN}/auth/login`, undefined, authEnv);
    const state = new URL(loginRes.headers.get('location') ?? '').searchParams.get('state') ?? '';

    const cbRes = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=ok&state=${encodeURIComponent(state)}&iss=${encodeURIComponent('https://discord.com')}`,
      {
        headers: {
          Cookie: `__Host-oauth=${state}; __Host-session=${prior.sessionId}`,
        },
      },
      authEnv,
    );
    expect(cbRes.status).toBe(302);
    const rotatedSessionId = extractCookieValue(cbRes.headers, '__Host-session');
    expect(rotatedSessionId).toBeTruthy();
    expect(rotatedSessionId).not.toBe(prior.sessionId);

    // Old pre-login session must no longer exist in D1.
    const oldRow = await testEnv.DB.prepare('SELECT id_hash FROM sessions WHERE id_hash = ?1')
      .bind(prior.idHash)
      .first();
    expect(oldRow).toBeNull();
  });

  it('enforces role-based idle expiry, absolute expiry (despite sliding), and 30-min fresh-login requirement', async () => {
    let now = 1_764_900_000;
    const ownerSession = await createSession(testEnv.DB, {
      userId: '100000000000000100',
      role: 'owner', // 1 h idle, 8 h absolute
      pepper: PEPPER,
      nowSeconds: now,
    });

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            user: { id: '100000000000000100', username: 'owner_user' },
            roles: [OWNER_ROLE_ID],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const callGuard = (requireFreshLogin: boolean) =>
      requireAuthorizedUser({
        request: new Request(`${SITE_ORIGIN}/api/owner/flags/guestChat`, {
          method: 'GET',
          headers: { Cookie: `__Host-session=${ownerSession.sessionId}` },
        }),
        config: TEST_CONFIG,
        env: makeAuthEnv(),
        db: testEnv.DB,
        environment: 'local',
        appVersion: '0.1.0',
        minimumRole: 'owner',
        requireFreshLogin,
        fetchFn: mockFetch,
        sleepFn: async () => {},
        nowSeconds: () => now,
      });

    // At 29 min: fresh login check succeeds.
    now += 29 * 60;
    const okFresh = await callGuard(true);
    expect(okFresh.user.role).toBe('owner');

    // At 31 min: normal request succeeds, but dangerous action (requireFreshLogin) returns 401.
    now += 2 * 60;
    await expect(callGuard(false)).resolves.toMatchObject({ user: { role: 'owner' } });
    await expect(callGuard(true)).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });

    // Slide every 45 min until passing the 8 h absolute cap -> must expire at 8 h!
    for (let step = 0; step < 10; step += 1) {
      now += 45 * 60;
      if (now - 1_764_900_000 < 8 * 3600) {
        await expect(callGuard(false)).resolves.toMatchObject({ user: { role: 'owner' } });
      }
    }
    await expect(callGuard(false)).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });

    // Idle expiry test on a separate Owner session (no activity for > 1 h).
    const idleSession = await createSession(testEnv.DB, {
      userId: '100000000000000100',
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });
    now += 3601;
    await expect(
      requireAuthorizedUser({
        request: new Request(`${SITE_ORIGIN}/api/me`, {
          headers: { Cookie: `__Host-session=${idleSession.sessionId}` },
        }),
        config: TEST_CONFIG,
        env: makeAuthEnv(),
        db: testEnv.DB,
        environment: 'local',
        appVersion: '0.1.0',
        minimumRole: 'member',
        fetchFn: mockFetch,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });

  it('enforces live Discord role checks (cache expiry), ignores client-forged roles, blocks cross-user CSRF/IDOR, and blocks staff-on-owner', async () => {
    let now = 1_764_900_000;
    let liveRoles: string[] = [STAFF_ROLE_ID];
    const staffUserId = '100000000000000201';
    const ownerUserId = '100000000000000100';
    const memberUserId = '100000000000000301';

    const staffSession = await createSession(testEnv.DB, {
      userId: staffUserId,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const otherSession = await createSession(testEnv.DB, {
      userId: memberUserId,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            user: { id: staffUserId, username: 'staff_user' },
            roles: liveRoles,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    // 1. Cross-user CSRF token (using member's CSRF token with staff's session cookie) -> 403.
    await expect(
      requireAuthorizedUser({
        request: new Request(`${SITE_ORIGIN}/api/staff/queue`, {
          method: 'POST',
          headers: {
            Cookie: `__Host-session=${staffSession.sessionId}`,
            Origin: SITE_ORIGIN,
            'Sec-Fetch-Site': 'same-origin',
            'X-CSRF-Token': otherSession.csrfToken,
          },
        }),
        config: TEST_CONFIG,
        env: makeAuthEnv(),
        db: testEnv.DB,
        environment: 'local',
        appVersion: '0.1.0',
        minimumRole: 'staff',
        fetchFn: mockFetch,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 2. Staff passes staff gate with valid CSRF, but fails owner gate even with forged X-Role header.
    const staffAuth = await requireAuthorizedUser({
      request: new Request(`${SITE_ORIGIN}/api/staff/queue`, {
        method: 'POST',
        headers: {
          Cookie: `__Host-session=${staffSession.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': staffSession.csrfToken,
          'X-Role': 'owner',
        },
      }),
      config: TEST_CONFIG,
      env: makeAuthEnv(),
      db: testEnv.DB,
      environment: 'local',
      appVersion: '0.1.0',
      minimumRole: 'staff',
      fetchFn: mockFetch,
      nowSeconds: () => now,
    });
    expect(staffAuth.user.role).toBe('staff');

    await expect(
      requireAuthorizedUser({
        request: new Request(`${SITE_ORIGIN}/api/owner/health`, {
          method: 'GET',
          headers: {
            Cookie: `__Host-session=${staffSession.sessionId}`,
            'X-Role': 'owner',
          },
        }),
        config: TEST_CONFIG,
        env: makeAuthEnv(),
        db: testEnv.DB,
        environment: 'local',
        appVersion: '0.1.0',
        minimumRole: 'owner',
        fetchFn: mockFetch,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 3. Role revocation in Discord takes effect immediately after the 60 s cache expires!
    liveRoles = [];
    now += 61;
    await expect(
      requireAuthorizedUser({
        request: new Request(`${SITE_ORIGIN}/api/staff/queue`, {
          method: 'GET',
          headers: { Cookie: `__Host-session=${staffSession.sessionId}` },
        }),
        config: TEST_CONFIG,
        env: makeAuthEnv(),
        db: testEnv.DB,
        environment: 'local',
        appVersion: '0.1.0',
        minimumRole: 'staff',
        fetchFn: mockFetch,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 4. IDOR guard: user cannot access another user's resource.
    expect(() => assertResourceOwnership(staffUserId, staffUserId)).not.toThrow();
    expect(() => assertResourceOwnership(staffUserId, memberUserId)).toThrowError(/Access denied/);

    // 5. Staff-on-Owner, self-moderation, equal-role, and disabled staff ban all return 403!
    await expect(
      assertCanModerateTarget({
        actor: { id: staffUserId, role: 'staff' },
        targetUserId: ownerUserId,
        targetRole: 'owner',
        action: 'timeout',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      assertCanModerateTarget({
        actor: { id: staffUserId, role: 'staff' },
        targetUserId: staffUserId,
        targetRole: 'staff',
        action: 'timeout',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      assertCanModerateTarget({
        actor: { id: staffUserId, role: 'staff' },
        targetUserId: '100000000000000202',
        targetRole: 'staff',
        action: 'kick',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      assertCanModerateTarget({
        actor: { id: staffUserId, role: 'staff' },
        targetUserId: memberUserId,
        targetRole: 'member',
        action: 'ban',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Allowed cases: Staff timeout on Member, and Owner ban on Staff.
    await expect(
      assertCanModerateTarget({
        actor: { id: staffUserId, role: 'staff' },
        targetUserId: memberUserId,
        targetRole: 'member',
        action: 'timeout',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertCanModerateTarget({
        actor: { id: ownerUserId, role: 'owner' },
        targetUserId: staffUserId,
        targetRole: 'staff',
        action: 'ban',
        staffCanBan: false,
        db: testEnv.DB,
        nowSeconds: () => now,
      }),
    ).resolves.toBeUndefined();

    // Every denied role check / hierarchy attempt recorded a `role_check_denied` security event.
    const deniedCount = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE kind = 'role_check_denied'",
    ).first<{ n: number }>();
    expect(deniedCount?.n).toBeGreaterThanOrEqual(6);
  });
});
