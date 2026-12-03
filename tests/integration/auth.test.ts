import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const REDIRECT_URI = `${SITE_ORIGIN}/auth/callback`;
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
  },
};

function makeAuthEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_auth_test',
    DISCORD_CLIENT_ID: '100000000000000777',
    DISCORD_CLIENT_SECRET: 'synthetic_client_secret_for_auth_test',
    OAUTH_REDIRECT_URI: REDIRECT_URI,
    SESSION_PEPPER: 'synthetic_session_pepper_for_auth_test_32b',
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

function createMockDiscordOAuthFetch(options?: {
  userId?: string;
  roles?: string[];
  revokedTokens?: string[];
  tokenExchanges?: Array<{ body: string }>;
}) {
  const userId = options?.userId ?? '100000000000000555';
  const roles = options?.roles ?? [STAFF_ROLE_ID];
  const revokedTokens = options?.revokedTokens ?? [];
  const tokenExchanges = options?.tokenExchanges ?? [];

  return vi.fn<typeof fetch>(async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.endsWith('/oauth2/token')) {
      const bodyStr = String(init?.body ?? '');
      tokenExchanges.push({ body: bodyStr });
      return new Response(
        JSON.stringify({
          access_token: 'synthetic_access_token_xyz',
          token_type: 'Bearer',
          expires_in: 604800,
          refresh_token: 'synthetic_refresh_token_xyz',
          scope: 'identify guilds.members.read',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.endsWith('/oauth2/token/revoke')) {
      const params = new URLSearchParams(String(init?.body ?? ''));
      const token = params.get('token');
      if (token) {
        revokedTokens.push(token);
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({
          id: userId,
          username: 'nadia_waluh',
          global_name: 'Nadia',
          avatar: 'abc12345',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (
      url.endsWith(`/users/@me/guilds/${TEST_CONFIG.discord.guildId}/member`) ||
      url.endsWith(`/guilds/${TEST_CONFIG.discord.guildId}/members/${userId}`)
    ) {
      return new Response(
        JSON.stringify({
          user: {
            id: userId,
            username: 'nadia_waluh',
            global_name: 'Nadia',
            avatar: 'abc12345',
          },
          nick: 'Nadia Staff',
          roles,
          joined_at: '2025-01-10T00:00:00.000Z',
          premium_since: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response('not found', { status: 404 });
  });
}

describe('Discord OAuth2 PKCE, opaque D1 sessions, CSRF, and logout (T-011 / SECURITY.md §4)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('completes PKCE login, revokes Discord tokens, hashes sessions in D1, serves /api/me, and logs out with CSRF', async () => {
    const now = 1_764_800_000;
    const revokedTokens: string[] = [];
    const tokenExchanges: Array<{ body: string }> = [];
    const mockFetch = createMockDiscordOAuthFetch({ revokedTokens, tokenExchanges });
    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const authEnv = makeAuthEnv();

    // 1. GET /auth/login
    const loginRes = await app.request(
      `${SITE_ORIGIN}/auth/login?return_to=/en/dashboard`,
      { headers: { 'CF-Connecting-IP': '198.51.100.10' } },
      authEnv,
    );
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get('cache-control')).toBe('no-store');
    expect(loginRes.headers.get('referrer-policy')).toBe('no-referrer');

    const authorizeUrl = new URL(loginRes.headers.get('location') ?? '');
    expect(authorizeUrl.origin).toBe('https://discord.com');
    expect(authorizeUrl.pathname).toBe('/oauth2/authorize');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorizeUrl.searchParams.get('scope')).toBe('identify guilds.members.read');

    const state = authorizeUrl.searchParams.get('state') ?? '';
    const oauthCookieVal = extractCookieValue(loginRes.headers, '__Host-oauth');
    expect(oauthCookieVal).toBe(state);

    // Raw state must NOT be stored verbatim in D1 oauth_states.
    const stateRow = await testEnv.DB.prepare(
      'SELECT state_hash, return_to FROM oauth_states',
    ).first<{
      state_hash: string;
      return_to: string;
    }>();
    expect(stateRow?.state_hash).not.toBe(state);
    expect(stateRow?.return_to).toBe('/en/dashboard');

    // 2. GET /auth/callback
    const cbRes = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=synthetic_code_1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent('https://discord.com')}`,
      {
        headers: {
          Cookie: `__Host-oauth=${state}`,
          'User-Agent': 'BarudakTestBrowser/1.0',
          'CF-Connecting-IP': '198.51.100.10',
        },
      },
      authEnv,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toBe('/en/dashboard');
    expect(cbRes.headers.get('cache-control')).toBe('no-store');

    // Both access_token and refresh_token were revoked immediately and PKCE verifier was sent.
    expect(tokenExchanges).toHaveLength(1);
    expect(tokenExchanges[0]?.body).toContain('code_verifier=');
    expect(revokedTokens).toEqual(['synthetic_access_token_xyz', 'synthetic_refresh_token_xyz']);

    // oauth_states row was consumed (single-use).
    const remainingStates = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM oauth_states',
    ).first<{
      n: number;
    }>();
    expect(remainingStates?.n).toBe(0);

    // Session cookie is opaque; D1 stores only HMAC hash and Staff lifetimes (2 h / 12 h).
    const sessionId = extractCookieValue(cbRes.headers, '__Host-session');
    expect(sessionId).toBeTruthy();
    const sessionRow = await testEnv.DB.prepare(
      'SELECT id_hash, user_id, idle_expires, absolute_expires, created_at FROM sessions',
    ).first<{
      id_hash: string;
      user_id: string;
      idle_expires: number;
      absolute_expires: number;
      created_at: number;
    }>();
    expect(sessionRow?.id_hash).not.toBe(sessionId);
    expect(sessionRow?.user_id).toBe('100000000000000555');
    expect((sessionRow?.idle_expires ?? 0) - (sessionRow?.created_at ?? 0)).toBe(2 * 3600);
    expect((sessionRow?.absolute_expires ?? 0) - (sessionRow?.created_at ?? 0)).toBe(12 * 3600);

    // 3. GET /api/me returns live member profile + CSRF token.
    const meRes = await app.request(
      `${SITE_ORIGIN}/api/me`,
      { headers: { Cookie: `__Host-session=${sessionId}` } },
      authEnv,
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get('cache-control')).toBe('private, no-store');
    const meBody = (await meRes.json()) as {
      user: { id: string; role: string; displayName: string; isMember: boolean };
      csrfToken: string;
    };
    expect(meBody.user.id).toBe('100000000000000555');
    expect(meBody.user.role).toBe('staff');
    expect(meBody.user.displayName).toBe('Nadia Staff');
    expect(meBody.csrfToken.length).toBeGreaterThan(20);

    // 4. Logout rejects bad CSRF, cross-origin, and GET; succeeds with valid POST + Origin + CSRF.
    const getLogout = await app.request(`${SITE_ORIGIN}/auth/logout`, undefined, authEnv);
    expect(getLogout.status).toBe(404);

    const badCsrf = await app.request(
      `${SITE_ORIGIN}/auth/logout`,
      {
        method: 'POST',
        headers: {
          Cookie: `__Host-session=${sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': 'wrong-csrf-token',
        },
      },
      authEnv,
    );
    expect(badCsrf.status).toBe(403);

    const crossOrigin = await app.request(
      `${SITE_ORIGIN}/auth/logout`,
      {
        method: 'POST',
        headers: {
          Cookie: `__Host-session=${sessionId}`,
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
          'X-CSRF-Token': meBody.csrfToken,
        },
      },
      authEnv,
    );
    expect(crossOrigin.status).toBe(403);

    const okLogout = await app.request(
      `${SITE_ORIGIN}/auth/logout`,
      {
        method: 'POST',
        headers: {
          Cookie: `__Host-session=${sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': meBody.csrfToken,
        },
      },
      authEnv,
    );
    expect(okLogout.status).toBe(200);

    // Subsequent /api/me must fail with 401.
    const afterLogout = await app.request(
      `${SITE_ORIGIN}/api/me`,
      { headers: { Cookie: `__Host-session=${sessionId}` } },
      authEnv,
    );
    expect(afterLogout.status).toBe(401);
  });

  it('rejects wrong iss, mismatched cookie state, reused state, and expired sessions cleanly', async () => {
    let now = 1_764_800_000;
    const tokenExchanges: Array<{ body: string }> = [];
    const mockFetch = createMockDiscordOAuthFetch({ tokenExchanges });
    const app = createApp({
      hubConfig: TEST_CONFIG,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    const authEnv = makeAuthEnv();

    // Wrong issuer -> 400 and never exchanges token.
    const login1 = await app.request(`${SITE_ORIGIN}/auth/login`, undefined, authEnv);
    const state1 = new URL(login1.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const badIss = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=c1&state=${encodeURIComponent(state1)}&iss=https://evil.example`,
      { headers: { Cookie: `__Host-oauth=${state1}` } },
      authEnv,
    );
    expect(badIss.status).toBe(400);
    expect(tokenExchanges).toHaveLength(0);

    // Reusing state1 (already deleted on first callback attempt) -> 403.
    const replay = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=c1&state=${encodeURIComponent(state1)}&iss=${encodeURIComponent('https://discord.com')}`,
      { headers: { Cookie: `__Host-oauth=${state1}` } },
      authEnv,
    );
    expect(replay.status).toBe(403);
    expect(tokenExchanges).toHaveLength(0);

    // Mismatched cookie -> 403.
    const login2 = await app.request(`${SITE_ORIGIN}/auth/login`, undefined, authEnv);
    const state2 = new URL(login2.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const badCookie = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=c2&state=${encodeURIComponent(state2)}&iss=${encodeURIComponent('https://discord.com')}`,
      { headers: { Cookie: '__Host-oauth=different_browser_state' } },
      authEnv,
    );
    expect(badCookie.status).toBe(403);
    expect(tokenExchanges).toHaveLength(0);

    // Expired state (> 10 min) -> 403.
    const login3 = await app.request(`${SITE_ORIGIN}/auth/login`, undefined, authEnv);
    const state3 = new URL(login3.headers.get('location') ?? '').searchParams.get('state') ?? '';
    now += 601;
    const expired = await app.request(
      `${SITE_ORIGIN}/auth/callback?code=c3&state=${encodeURIComponent(state3)}&iss=${encodeURIComponent('https://discord.com')}`,
      { headers: { Cookie: `__Host-oauth=${state3}` } },
      authEnv,
    );
    expect(expired.status).toBe(403);
    expect(tokenExchanges).toHaveLength(0);
  });

  it('revokes every session for the current user on POST /auth/logout-all without affecting other users', async () => {
    const now = 1_764_800_000;
    const authEnv = makeAuthEnv();

    const doLogin = async (userId: string) => {
      const app = createApp({
        hubConfig: TEST_CONFIG,
        fetchFn: createMockDiscordOAuthFetch({ userId, roles: [] }),
        sleepFn: async () => {},
        nowSeconds: () => now,
      });
      const login = await app.request(`${SITE_ORIGIN}/auth/login`, undefined, authEnv);
      const state = new URL(login.headers.get('location') ?? '').searchParams.get('state') ?? '';
      const cb = await app.request(
        `${SITE_ORIGIN}/auth/callback?code=ok&state=${encodeURIComponent(state)}&iss=${encodeURIComponent('https://discord.com')}`,
        { headers: { Cookie: `__Host-oauth=${state}` } },
        authEnv,
      );
      return { app, sessionId: extractCookieValue(cb.headers, '__Host-session') ?? '' };
    };

    const u1a = await doLogin('100000000000000111');
    const u1b = await doLogin('100000000000000111');
    const u2 = await doLogin('100000000000000222');

    const meRes = await u1a.app.request(
      `${SITE_ORIGIN}/api/me`,
      { headers: { Cookie: `__Host-session=${u1a.sessionId}` } },
      authEnv,
    );
    const { csrfToken } = (await meRes.json()) as { csrfToken: string };

    const logoutAll = await u1a.app.request(
      `${SITE_ORIGIN}/auth/logout-all`,
      {
        method: 'POST',
        headers: {
          Cookie: `__Host-session=${u1a.sessionId}`,
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': csrfToken,
        },
      },
      authEnv,
    );
    expect(logoutAll.status).toBe(200);
    const body = (await logoutAll.json()) as { ok: boolean; revokedCount: number };
    expect(body).toEqual({ ok: true, revokedCount: 2 });

    // Both u1 sessions are gone; u2 session still works.
    expect(
      (
        await u1b.app.request(
          `${SITE_ORIGIN}/api/me`,
          { headers: { Cookie: `__Host-session=${u1b.sessionId}` } },
          authEnv,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await u2.app.request(
          `${SITE_ORIGIN}/api/me`,
          { headers: { Cookie: `__Host-session=${u2.sessionId}` } },
          authEnv,
        )
      ).status,
    ).toBe(200);
  });
});
