import {
  FRESH_LOGIN_MAX_AGE_SECONDS,
  SESSION_LIFETIMES_SECONDS,
  type AuthRole,
} from '@barudak-waluh/shared';
import { getSecurityCookieName, parseCookieHeader } from '../lib/cookies';
import { AppError } from '../lib/errors';

const textEncoder = new TextEncoder();

export interface SessionRecord {
  idHash: string;
  userId: string;
  csrfToken: string;
  uaHash: string | null;
  createdAt: number;
  lastSeen: number;
  idleExpires: number;
  absoluteExpires: number;
}

export interface CreatedSession {
  sessionId: string;
  idHash: string;
  csrfToken: string;
  idleMaxAgeSeconds: number;
  createdAt: number;
}

interface SessionRow {
  id_hash: string;
  user_id: string;
  csrf_token: string;
  ua_hash: string | null;
  created_at: number;
  last_seen: number;
  idle_expires: number;
  absolute_expires: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Generates a cryptographically secure URL-safe random token using Web Crypto. */
export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** Computes an RFC 7636 PKCE S256 code_challenge from a code_verifier. */
export async function computePkceS256Challenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(codeVerifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

/** Computes keyed HMAC-SHA256 hex digest so D1 leaks never yield working tokens (SECURITY.md §4.2). */
export async function hmacSha256Hex(pepper: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(value));
  return bytesToHex(new Uint8Array(signature));
}

/** Constant-time string comparison for CSRF tokens and OAuth state values. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Enforces same-origin (Origin + Sec-Fetch-Site) and session-bound X-CSRF-Token (SECURITY.md §4.3). */
export function assertSameOriginAndCsrf(
  request: Request,
  session: SessionRecord,
  siteUrl: string,
  environment: string,
): void {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin') {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }

  const origin = request.headers.get('origin');
  if (!origin) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Missing request origin',
    });
  }

  const requestOrigin = new URL(request.url).origin;
  const siteOrigin = new URL(siteUrl).origin;
  const originMatches =
    environment === 'production'
      ? origin === siteOrigin && origin === requestOrigin
      : origin === requestOrigin || origin === siteOrigin;

  if (!originMatches) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected',
    });
  }

  const providedCsrf = request.headers.get('x-csrf-token')?.trim() ?? '';
  if (!constantTimeEqual(providedCsrf, session.csrfToken)) {
    throw new AppError({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Invalid CSRF token',
    });
  }
}

/** Creates a fresh 256-bit opaque server-side session stored hashed in D1 (SECURITY.md §4.2). */
export async function createSession(
  db: D1Database,
  options: {
    userId: string;
    role: AuthRole;
    userAgent?: string | null | undefined;
    pepper: string;
    nowSeconds: number;
  },
): Promise<CreatedSession> {
  const sessionId = randomBase64Url(32);
  const csrfToken = randomBase64Url(32);
  const idHash = await hmacSha256Hex(options.pepper, sessionId);
  const uaHash = options.userAgent
    ? await hmacSha256Hex(options.pepper, options.userAgent.slice(0, 256))
    : null;
  const lifetimes = SESSION_LIFETIMES_SECONDS[options.role];
  const idleExpires = options.nowSeconds + lifetimes.idle;
  const absoluteExpires = options.nowSeconds + lifetimes.absolute;

  await db
    .prepare(
      `INSERT INTO sessions (
         id_hash, user_id, csrf_token, ua_hash, created_at, last_seen, idle_expires, absolute_expires
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(
      idHash,
      options.userId,
      csrfToken,
      uaHash,
      options.nowSeconds,
      options.nowSeconds,
      idleExpires,
      absoluteExpires,
    )
    .run();

  return {
    sessionId,
    idHash,
    csrfToken,
    idleMaxAgeSeconds: lifetimes.idle,
    createdAt: options.nowSeconds,
  };
}

/**
 * Resolves and validates the opaque session cookie against D1.
 * Rejects missing, unknown, idle-expired, or absolute-expired sessions; slides `last_seen` when valid.
 */
export async function resolveAuthenticatedSession(
  request: Request,
  options: {
    db: D1Database | undefined;
    pepper: string;
    environment: string;
    nowSeconds: number;
  },
): Promise<SessionRecord | null> {
  if (!options.db) {
    return null;
  }

  const isHttps = new URL(request.url).protocol === 'https:';
  const cookieName = getSecurityCookieName('session', {
    environment: options.environment,
    isHttps,
  });
  const rawSessionId = parseCookieHeader(request.headers.get('cookie')).get(cookieName);
  if (!rawSessionId || rawSessionId.length < 32 || rawSessionId.length > 128) {
    return null;
  }

  const idHash = await hmacSha256Hex(options.pepper, rawSessionId);
  const row = await options.db
    .prepare(
      `SELECT id_hash, user_id, csrf_token, ua_hash, created_at, last_seen, idle_expires, absolute_expires
       FROM sessions WHERE id_hash = ?1`,
    )
    .bind(idHash)
    .first<SessionRow>();

  if (!row) {
    return null;
  }

  if (options.nowSeconds >= row.idle_expires || options.nowSeconds >= row.absolute_expires) {
    await options.db.prepare('DELETE FROM sessions WHERE id_hash = ?1').bind(idHash).run();
    return null;
  }

  const idleSpan = Math.max(60, row.idle_expires - row.last_seen);
  const nextIdleExpires = Math.min(row.absolute_expires, options.nowSeconds + idleSpan);
  await options.db
    .prepare('UPDATE sessions SET last_seen = ?1, idle_expires = ?2 WHERE id_hash = ?3')
    .bind(options.nowSeconds, nextIdleExpires, idHash)
    .run();

  return {
    idHash: row.id_hash,
    userId: row.user_id,
    csrfToken: row.csrf_token,
    uaHash: row.ua_hash,
    createdAt: row.created_at,
    lastSeen: options.nowSeconds,
    idleExpires: nextIdleExpires,
    absoluteExpires: row.absolute_expires,
  };
}

/** Rotates an existing session to a fresh random ID and CSRF token (privilege escalation / login). */
export async function rotateSession(
  db: D1Database,
  oldIdHash: string,
  options: {
    userId: string;
    role: AuthRole;
    userAgent?: string | null | undefined;
    pepper: string;
    nowSeconds: number;
  },
): Promise<CreatedSession> {
  await revokeSession(db, oldIdHash);
  return createSession(db, options);
}

/** Returns true if the session was created within the 30-minute fresh-login window (SECURITY.md §4.2). */
export function isSessionFresh(session: SessionRecord, nowSeconds: number): boolean {
  return nowSeconds - session.createdAt <= FRESH_LOGIN_MAX_AGE_SECONDS;
}

/** Deletes a single server-side session row. */
export async function revokeSession(db: D1Database, idHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id_hash = ?1').bind(idHash).run();
}

/** Deletes every server-side session belonging to a user (`POST /auth/logout-all`). */
export async function revokeAllUserSessions(db: D1Database, userId: string): Promise<number> {
  const result = await db.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(userId).run();
  return result.meta.changes ?? 0;
}

/** Incident button: revokes every active session in D1 (Owner emergency containment). */
export async function revokeAllSessions(db: D1Database): Promise<number> {
  const result = await db.prepare('DELETE FROM sessions').run();
  return result.meta.changes ?? 0;
}

/** Deletes expired sessions from D1 (run hourly by the scheduler). */
export async function purgeExpiredSessions(db: D1Database, nowSeconds: number): Promise<number> {
  const result = await db
    .prepare('DELETE FROM sessions WHERE idle_expires <= ?1 OR absolute_expires <= ?1')
    .bind(nowSeconds)
    .run();
  return result.meta.changes ?? 0;
}

/** Deletes expired OAuth state records from D1 (TTL 10 min, SECURITY.md §4.1). */
export async function purgeExpiredOAuthStates(db: D1Database, nowSeconds: number): Promise<number> {
  const result = await db
    .prepare('DELETE FROM oauth_states WHERE expires_at <= ?1')
    .bind(nowSeconds)
    .run();
  return result.meta.changes ?? 0;
}
