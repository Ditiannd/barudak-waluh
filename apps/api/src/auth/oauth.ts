import {
  AuthMeResponseSchema,
  AuthMeUserSchema,
  DISCORD_OAUTH_AUTHORIZE_URL,
  DISCORD_OAUTH_ISSUER,
  DISCORD_OAUTH_MINIMAL_SCOPES,
  DiscordGuildMemberMeSchema,
  DiscordOAuthUserSchema,
  DiscordTokenResponseSchema,
  OAUTH_STATE_TTL_SECONDS,
  buildDiscordUserAvatarUrl,
  resolveMemberRole,
  resolveSafeReturnPath,
  z,
  type AuthMeResponse,
  type AuthMeUser,
  type HubConfig,
} from '@barudak-waluh/shared';
import { createD1Cache } from '../cache/d1-cache';
import { DiscordApiError, RequestBudget, discordFetch } from '../discord/client';
import { recordSecurityEvent } from '../lib/audit';
import {
  COOKIE_MAX_AGE_SECONDS,
  getSecurityCookieName,
  parseCookieHeader,
  serializeClearSecurityCookie,
  serializeSecurityCookie,
} from '../lib/cookies';
import { AppError } from '../lib/errors';
import { consumeRateLimit } from '../lib/rate-limit';
import {
  assertSameOriginAndCsrf,
  computePkceS256Challenge,
  constantTimeEqual,
  createSession,
  hmacSha256Hex,
  purgeExpiredOAuthStates,
  randomBase64Url,
  resolveAuthenticatedSession,
  revokeAllUserSessions,
  revokeSession,
} from './sessions';

const MAX_ACTIVE_OAUTH_STATES = 500;
const MEMBER_PROFILE_CACHE_TTL_SECONDS = 60;
const AUTH_IP_LIMIT_PER_MIN = 30;
const LOGOUT_LIMIT_PER_MIN = 30;
const LOGOUT_ALL_LIMIT_PER_HOUR = 5;
const ME_LIMIT_PER_MIN = 60;
const AnyObjectSchema = z.record(z.string(), z.unknown());

export interface AuthRouteOptions {
  request: Request;
  config: HubConfig;
  env: Record<string, unknown>;
  db: D1Database | undefined;
  environment: string;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}

interface OAuthStateRow {
  state_hash: string;
  code_verifier: string;
  return_to: string;
  expires_at: number;
}

function getRequiredEnv(env: Record<string, unknown>, key: string): string {
  const val = env[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication service is not configured',
    });
  }
  return val.trim();
}

function getClientIp(request: Request, environment: string): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) {
    return cfIp;
  }
  if (environment === 'production') {
    return 'unknown';
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded && forwarded.length > 0 ? forwarded : 'unknown';
}

function getDailySalt(pepper: string, nowSeconds: number): string {
  const utcDay = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  return `${utcDay}:${pepper}`;
}

function assertValidRedirectUri(redirectUri: string, siteUrl: string, environment: string): string {
  if (redirectUri.includes('*')) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication redirect URI must not contain wildcards',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication redirect URI is invalid',
    });
  }
  const isLocalHttp =
    environment === 'local' &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication redirect URI must use HTTPS',
    });
  }
  if (parsed.pathname !== '/auth/callback' || parsed.search !== '' || parsed.hash !== '') {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication redirect URI must target /auth/callback exactly',
    });
  }
  if (environment === 'production' && parsed.origin !== new URL(siteUrl).origin) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication redirect URI origin mismatch',
    });
  }
  return parsed.toString();
}

async function revokeDiscordTokenBestEffort(options: {
  token: string;
  tokenTypeHint: 'access_token' | 'refresh_token';
  clientId: string;
  clientSecret: string;
  config: HubConfig;
  appVersion: string;
  budget: RequestBudget;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
}): Promise<void> {
  try {
    const formBody = new URLSearchParams({
      client_id: options.clientId,
      client_secret: options.clientSecret,
      token: options.token,
      token_type_hint: options.tokenTypeHint,
    });
    await discordFetch({
      path: '/oauth2/token/revoke',
      method: 'POST',
      auth: 'none',
      formBody,
      schema: AnyObjectSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      maxRetries: 0,
      budget: options.budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
  } catch {
    // Token revocation is best-effort; tokens are never persisted either way.
  }
}

async function recordAuthEventSafe(
  db: D1Database | undefined,
  kind:
    'login_success' | 'login_failure' | 'callback_anomaly' | 'session_revoked' | 'rate_limit_hit',
  now: number,
  userId?: string | null,
  detail?: Record<string, unknown>,
): Promise<void> {
  try {
    await recordSecurityEvent({ db, kind, userId, detail, nowSeconds: () => now });
  } catch {
    // Security telemetry errors must never crash auth flows.
  }
}

/**
 * Handles `GET /auth/login` (`docs/SECURITY.md` §4.1):
 * Rate-limits per hashed IP, caps pending oauth_states, generates 128-bit state + PKCE S256,
 * persists hashed state in D1 (10 min TTL), sets `__Host-oauth`, and redirects to Discord.
 */
export async function handleAuthLogin(options: AuthRouteOptions): Promise<Response> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication store is unavailable',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const clientId = getRequiredEnv(options.env, 'DISCORD_CLIENT_ID');
  const redirectUri = assertValidRedirectUri(
    getRequiredEnv(options.env, 'OAUTH_REDIRECT_URI'),
    options.config.site.url,
    options.environment,
  );
  const pepper = getRequiredEnv(options.env, 'SESSION_PEPPER');

  const ipLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'auth_login',
    identifier: getClientIp(options.request, options.environment),
    salt: getDailySalt(pepper, now),
    limit: AUTH_IP_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!ipLimit.allowed) {
    await recordAuthEventSafe(options.db, 'rate_limit_hit', now, null, { route: '/auth/login' });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many login attempts. Please try again shortly.',
      retryAfter: ipLimit.retryAfterSeconds,
    });
  }

  await purgeExpiredOAuthStates(options.db, now);
  const activeCountRow = await options.db
    .prepare('SELECT COUNT(*) AS n FROM oauth_states')
    .first<{ n: number }>();
  if ((activeCountRow?.n ?? 0) >= MAX_ACTIVE_OAUTH_STATES) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Login is temporarily busy. Please try again in a moment.',
      retryAfter: 30,
    });
  }

  const state = randomBase64Url(16);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await computePkceS256Challenge(codeVerifier);
  const stateHash = await hmacSha256Hex(pepper, state);
  const url = new URL(options.request.url);
  const returnTo = resolveSafeReturnPath(url.searchParams.get('return_to'));
  const expiresAt = now + OAUTH_STATE_TTL_SECONDS;

  await options.db
    .prepare(
      `INSERT INTO oauth_states (state_hash, code_verifier, return_to, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
    .bind(stateHash, codeVerifier, returnTo, now, expiresAt)
    .run();

  const authorizeUrl = new URL(DISCORD_OAUTH_AUTHORIZE_URL);
  authorizeUrl.searchParams.set('client_id', clientId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('scope', DISCORD_OAUTH_MINIMAL_SCOPES.join(' '));
  authorizeUrl.searchParams.set('state', state);
  authorizeUrl.searchParams.set('code_challenge', codeChallenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');

  const oauthCookie = serializeSecurityCookie({
    kind: 'oauth',
    value: state,
    maxAgeSeconds: COOKIE_MAX_AGE_SECONDS.oauth,
    environment: options.environment,
    isHttps: url.protocol === 'https:',
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
      'Cache-Control': 'no-store',
      'Set-Cookie': oauthCookie,
    },
  });
}

/**
 * Handles `GET /auth/callback` (`docs/SECURITY.md` §4.1):
 * Verifies `iss`, browser-bound `__Host-oauth` cookie, single-use D1 state (deleted immediately),
 * exchanges code with client secret + PKCE verifier, reads user & guild member, revokes Discord tokens,
 * creates an opaque D1 session, sets `__Host-session`, and redirects to the allow-listed `return_to`.
 */
export async function handleAuthCallback(options: AuthRouteOptions): Promise<Response> {
  if (!options.db) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Authentication store is unavailable',
    });
  }

  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const clientId = getRequiredEnv(options.env, 'DISCORD_CLIENT_ID');
  const clientSecret = getRequiredEnv(options.env, 'DISCORD_CLIENT_SECRET');
  const redirectUri = assertValidRedirectUri(
    getRequiredEnv(options.env, 'OAUTH_REDIRECT_URI'),
    options.config.site.url,
    options.environment,
  );
  const pepper = getRequiredEnv(options.env, 'SESSION_PEPPER');

  const ipLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'auth_callback',
    identifier: getClientIp(options.request, options.environment),
    salt: getDailySalt(pepper, now),
    limit: AUTH_IP_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!ipLimit.allowed) {
    await recordAuthEventSafe(options.db, 'rate_limit_hit', now, null, { route: '/auth/callback' });
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication callbacks. Please try again shortly.',
      retryAfter: ipLimit.retryAfterSeconds,
    });
  }

  const reqUrl = new URL(options.request.url);
  const isHttps = reqUrl.protocol === 'https:';
  const clearOAuthCookie = serializeClearSecurityCookie('oauth', {
    environment: options.environment,
    isHttps,
  });

  const oauthError = reqUrl.searchParams.get('error');
  const code = reqUrl.searchParams.get('code')?.trim() ?? '';
  const state = reqUrl.searchParams.get('state')?.trim() ?? '';
  const issuer = reqUrl.searchParams.get('iss')?.trim() ?? '';

  // Consume any stored state record unconditionally on callback to enforce single-use (SECURITY.md §4.1 #4).
  const stateHash = state.length > 0 ? await hmacSha256Hex(pepper, state) : null;
  const storedState = stateHash
    ? await options.db
        .prepare(
          'SELECT state_hash, code_verifier, return_to, expires_at FROM oauth_states WHERE state_hash = ?1',
        )
        .bind(stateHash)
        .first<OAuthStateRow>()
    : null;
  if (stateHash && storedState) {
    await options.db
      .prepare('DELETE FROM oauth_states WHERE state_hash = ?1')
      .bind(stateHash)
      .run();
  }

  if (oauthError) {
    await recordAuthEventSafe(options.db, 'login_failure', now, null, { reason: 'provider_error' });
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Discord login was cancelled or denied',
    });
  }

  if (!code || !state) {
    await recordAuthEventSafe(options.db, 'callback_anomaly', now, null, {
      reason: 'missing_code_or_state',
    });
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid authentication callback',
    });
  }

  if (issuer !== DISCORD_OAUTH_ISSUER) {
    await recordAuthEventSafe(options.db, 'callback_anomaly', now, null, {
      reason: 'invalid_issuer',
    });
    throw new AppError({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Invalid authentication issuer',
    });
  }

  const oauthCookieName = getSecurityCookieName('oauth', {
    environment: options.environment,
    isHttps,
  });
  const cookieState = parseCookieHeader(options.request.headers.get('cookie')).get(oauthCookieName);
  if (!cookieState || !constantTimeEqual(cookieState, state)) {
    await recordAuthEventSafe(options.db, 'callback_anomaly', now, null, {
      reason: 'state_cookie_mismatch',
    });
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Authentication state mismatch',
    });
  }

  if (!storedState || storedState.expires_at <= now) {
    await recordAuthEventSafe(options.db, 'callback_anomaly', now, null, {
      reason: 'state_reused_or_expired',
    });
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Authentication state expired or already used',
    });
  }

  // RFC 7636 requires a 43-128 char PKCE code_verifier; never exchange a code without PKCE.
  if (
    !storedState.code_verifier ||
    storedState.code_verifier.length < 43 ||
    storedState.code_verifier.length > 128
  ) {
    await recordAuthEventSafe(options.db, 'callback_anomaly', now, null, {
      reason: 'missing_pkce_verifier',
    });
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Authentication PKCE verifier is missing or invalid',
    });
  }

  const budget = new RequestBudget(10);
  const tokenBody = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: storedState.code_verifier,
  });

  let tokenData: { access_token: string; refresh_token?: string | undefined };
  try {
    const tokenRes = await discordFetch({
      path: '/oauth2/token',
      method: 'POST',
      auth: 'none',
      formBody: tokenBody,
      schema: DiscordTokenResponseSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      maxRetries: 0,
      budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    tokenData = tokenRes.data;
  } catch {
    await recordAuthEventSafe(options.db, 'login_failure', now, null, {
      reason: 'token_exchange_failed',
    });
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication failed',
    });
  }

  let userId: string;
  let userRoleIds: string[] = [];
  let isGuildMember = false;

  try {
    const userRes = await discordFetch({
      path: '/users/@me',
      auth: 'bearer',
      bearerToken: tokenData.access_token,
      schema: DiscordOAuthUserSchema,
      userAgentUrl: options.config.site.url,
      appVersion: options.appVersion,
      maxRetries: 0,
      budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    userId = userRes.data.id;

    try {
      const memberRes = await discordFetch({
        path: `/users/@me/guilds/${options.config.discord.guildId}/member`,
        auth: 'bearer',
        bearerToken: tokenData.access_token,
        schema: DiscordGuildMemberMeSchema,
        userAgentUrl: options.config.site.url,
        appVersion: options.appVersion,
        maxRetries: 0,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
      userRoleIds = memberRes.data.roles;
      isGuildMember = true;
    } catch (memberErr) {
      if (!(memberErr instanceof DiscordApiError && memberErr.status === 404)) {
        throw memberErr;
      }
    }
  } catch {
    await recordAuthEventSafe(options.db, 'login_failure', now, null, {
      reason: 'profile_lookup_failed',
    });
    throw new AppError({
      status: 502,
      code: 'UPSTREAM_ERROR',
      message: 'Could not read Discord profile',
    });
  } finally {
    // SECURITY.md §4.1 #8: always revoke Discord tokens immediately and never persist them.
    await revokeDiscordTokenBestEffort({
      token: tokenData.access_token,
      tokenTypeHint: 'access_token',
      clientId,
      clientSecret,
      config: options.config,
      appVersion: options.appVersion,
      budget,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    if (tokenData.refresh_token) {
      await revokeDiscordTokenBestEffort({
        token: tokenData.refresh_token,
        tokenTypeHint: 'refresh_token',
        clientId,
        clientSecret,
        config: options.config,
        appVersion: options.appVersion,
        budget,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });
    }
  }

  // Rotate away any pre-existing session carried on the callback request (session fixation defence).
  const priorSession = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (priorSession) {
    await revokeSession(options.db, priorSession.idHash);
  }

  const role = resolveMemberRole(userRoleIds, isGuildMember, options.config.discord.roleIds);
  const created = await createSession(options.db, {
    userId,
    role,
    userAgent: options.request.headers.get('user-agent'),
    pepper,
    nowSeconds: now,
  });

  await recordAuthEventSafe(options.db, 'login_success', now, userId, { role });

  const sessionCookie = serializeSecurityCookie({
    kind: 'session',
    value: created.sessionId,
    maxAgeSeconds: created.idleMaxAgeSeconds,
    environment: options.environment,
    isHttps,
  });

  const headers = new Headers({
    Location: resolveSafeReturnPath(storedState.return_to),
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', clearOAuthCookie);
  headers.append('Set-Cookie', sessionCookie);

  return new Response(null, { status: 302, headers });
}

/** Handles `POST /auth/logout` (cookie + Origin + CSRF -> deletes current session & clears cookie). */
export async function handleAuthLogout(options: AuthRouteOptions): Promise<Response> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Session store unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const pepper = getRequiredEnv(options.env, 'SESSION_PEPPER');
  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }

  assertSameOriginAndCsrf(options.request, session, options.config.site.url, options.environment);

  const userLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'auth_logout',
    identifier: session.userId,
    salt: getDailySalt(pepper, now),
    limit: LOGOUT_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!userLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: userLimit.retryAfterSeconds,
    });
  }

  await revokeSession(options.db, session.idHash);
  await recordAuthEventSafe(options.db, 'session_revoked', now, session.userId, {
    scope: 'single',
  });

  const clearCookie = serializeClearSecurityCookie('session', {
    environment: options.environment,
    isHttps: new URL(options.request.url).protocol === 'https:',
  });

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': clearCookie,
    },
  });
}

/** Handles `POST /auth/logout-all` (cookie + Origin + CSRF -> revokes every session of the user). */
export async function handleAuthLogoutAll(options: AuthRouteOptions): Promise<Response> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Session store unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const pepper = getRequiredEnv(options.env, 'SESSION_PEPPER');
  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }

  assertSameOriginAndCsrf(options.request, session, options.config.site.url, options.environment);

  const userLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'auth_logout_all',
    identifier: session.userId,
    salt: getDailySalt(pepper, now),
    limit: LOGOUT_ALL_LIMIT_PER_HOUR,
    windowSeconds: 3600,
    nowSeconds: () => now,
  });
  if (!userLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many logout-all requests',
      retryAfter: userLimit.retryAfterSeconds,
    });
  }

  const revokedCount = await revokeAllUserSessions(options.db, session.userId);
  await recordAuthEventSafe(options.db, 'session_revoked', now, session.userId, {
    scope: 'all',
    revokedCount,
  });

  const clearCookie = serializeClearSecurityCookie('session', {
    environment: options.environment,
    isHttps: new URL(options.request.url).protocol === 'https:',
  });

  return new Response(JSON.stringify({ ok: true, revokedCount }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': clearCookie,
    },
  });
}

/**
 * Fetches live Discord member profile & roles using Bot auth cached in D1 for at most 60 s
 * (`docs/SECURITY.md` §4.2, §5 — roles are never stored inside the session row).
 */
export async function fetchLiveMemberProfile(options: {
  userId: string;
  config: HubConfig;
  botToken: string | undefined;
  db: D1Database | undefined;
  appVersion: string;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  nowSeconds?: (() => number) | undefined;
}): Promise<AuthMeUser> {
  const botToken = options.botToken?.trim();
  if (!botToken) {
    throw new AppError({
      status: 503,
      code: 'UNAVAILABLE',
      message: 'Member profile lookup is not configured',
    });
  }

  const cache = createD1Cache({ db: options.db, nowSeconds: options.nowSeconds });
  const cached = await cache.getOrFetch({
    key: `auth:member:${options.config.discord.guildId}:${options.userId}`,
    ttlSeconds: MEMBER_PROFILE_CACHE_TTL_SECONDS,
    schema: AuthMeUserSchema,
    fetcher: async () => {
      try {
        const memberRes = await discordFetch({
          path: `/guilds/${options.config.discord.guildId}/members/${options.userId}`,
          auth: 'bot',
          botToken,
          schema: DiscordGuildMemberMeSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        });
        const member = memberRes.data;
        const user = member.user;
        const username = user?.username ?? options.userId;
        const displayName = member.nick ?? user?.global_name ?? username;
        const role = resolveMemberRole(member.roles, true, options.config.discord.roleIds);

        return {
          id: options.userId,
          username,
          displayName,
          avatarUrl: buildDiscordUserAvatarUrl(options.userId, user?.avatar ?? null),
          role,
          roles: member.roles,
          isMember: true,
          joinedAt: member.joined_at ?? null,
          boostingSince: member.premium_since ?? null,
        };
      } catch (err) {
        if (!(err instanceof DiscordApiError && err.status === 404)) {
          throw err;
        }
        const userRes = await discordFetch({
          path: `/users/${options.userId}`,
          auth: 'bot',
          botToken,
          schema: DiscordOAuthUserSchema,
          userAgentUrl: options.config.site.url,
          appVersion: options.appVersion,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        });
        const user = userRes.data;
        return {
          id: user.id,
          username: user.username,
          displayName: user.global_name ?? user.username,
          avatarUrl: buildDiscordUserAvatarUrl(user.id, user.avatar),
          role: 'guest' as const,
          roles: [],
          isMember: false,
          joinedAt: null,
          boostingSince: null,
        };
      }
    },
  });

  return cached.data;
}

/** Handles `GET /api/me` (cookie auth -> live 60 s cached profile + session-bound CSRF token). */
export async function handleGetMe(options: AuthRouteOptions): Promise<AuthMeResponse> {
  if (!options.db) {
    throw new AppError({ status: 503, code: 'UNAVAILABLE', message: 'Session store unavailable' });
  }
  const now = options.nowSeconds ? options.nowSeconds() : Math.floor(Date.now() / 1000);
  const pepper = getRequiredEnv(options.env, 'SESSION_PEPPER');
  const session = await resolveAuthenticatedSession(options.request, {
    db: options.db,
    pepper,
    environment: options.environment,
    nowSeconds: now,
  });
  if (!session) {
    throw new AppError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication required',
    });
  }

  const userLimit = await consumeRateLimit({
    db: options.db,
    namespace: 'api_me',
    identifier: session.userId,
    salt: getDailySalt(pepper, now),
    limit: ME_LIMIT_PER_MIN,
    windowSeconds: 60,
    nowSeconds: () => now,
  });
  if (!userLimit.allowed) {
    throw new AppError({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      retryAfter: userLimit.retryAfterSeconds,
    });
  }

  const user = await fetchLiveMemberProfile({
    userId: session.userId,
    config: options.config,
    botToken:
      typeof options.env.DISCORD_BOT_TOKEN === 'string' ? options.env.DISCORD_BOT_TOKEN : undefined,
    db: options.db,
    appVersion: options.appVersion,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    nowSeconds: () => now,
  });

  return AuthMeResponseSchema.parse({
    user,
    csrfToken: session.csrfToken,
    sessionCreatedAt: new Date(session.createdAt * 1000).toISOString(),
  });
}
