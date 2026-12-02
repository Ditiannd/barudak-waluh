export type SecurityCookieKind = 'session' | 'oauth' | 'guest';

/** Default Max-Age lifetimes from docs/SECURITY.md section 4.2 & 7. */
export const COOKIE_MAX_AGE_SECONDS = {
  oauth: 10 * 60, // 10 minutes
  guest: 24 * 60 * 60, // 24 hours
  memberIdle: 7 * 24 * 60 * 60, // 7 days
  staffIdle: 2 * 60 * 60, // 2 hours
  ownerIdle: 60 * 60, // 1 hour
} as const;

const SAFE_COOKIE_VALUE_RE = /^[A-Za-z0-9._~+/=-]{1,512}$/;
const FORBIDDEN_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface CookieEnvOptions {
  environment: string;
  isHttps: boolean;
}

/**
 * Resolves the cookie name (`__Host-session`, `__Host-oauth`, `__Host-guest`).
 * Only plain-HTTP local development may drop the `__Host-` prefix (docs/SECURITY.md §4.2).
 */
export function getSecurityCookieName(kind: SecurityCookieKind, options: CookieEnvOptions): string {
  const isLocalPlainHttp = options.environment === 'local' && !options.isHttps;
  if (!options.isHttps && !isLocalPlainHttp) {
    throw new Error('Security cookies require HTTPS outside local development');
  }
  return isLocalPlainHttp ? kind : `__Host-${kind}`;
}

export interface SerializeSecurityCookieOptions extends CookieEnvOptions {
  kind: SecurityCookieKind;
  value: string;
  maxAgeSeconds: number;
}

/**
 * Serializes a Set-Cookie header enforcing Secure, HttpOnly, SameSite=Lax, Path=/,
 * no Domain attribute, and safe token characters (docs/SECURITY.md §7).
 */
export function serializeSecurityCookie(options: SerializeSecurityCookieOptions): string {
  if (!SAFE_COOKIE_VALUE_RE.test(options.value)) {
    throw new Error('Cookie value contains forbidden characters or invalid length');
  }
  if (!Number.isInteger(options.maxAgeSeconds) || options.maxAgeSeconds < 0) {
    throw new Error('Cookie maxAgeSeconds must be a non-negative integer');
  }

  const name = getSecurityCookieName(options.kind, options);
  const isLocalPlainHttp = options.environment === 'local' && !options.isHttps;
  const parts = [`${name}=${options.value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];

  if (!isLocalPlainHttp) {
    parts.push('Secure');
  }
  parts.push(`Max-Age=${options.maxAgeSeconds}`);
  return parts.join('; ');
}

/** Serializes an expiring Set-Cookie header that immediately clears the cookie. */
export function serializeClearSecurityCookie(
  kind: SecurityCookieKind,
  options: CookieEnvOptions,
): string {
  const name = getSecurityCookieName(kind, options);
  const isLocalPlainHttp = options.environment === 'local' && !options.isHttps;
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (!isLocalPlainHttp) {
    parts.push('Secure');
  }
  parts.push('Max-Age=0');
  return parts.join('; ');
}

/** Parses a Cookie request header safely without prototype pollution. */
export function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const segment of cookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = segment.slice(0, eqIndex).trim();
    const value = segment.slice(eqIndex + 1).trim();
    if (!key || FORBIDDEN_COOKIE_KEYS.has(key)) {
      continue;
    }
    if (!cookies.has(key)) {
      cookies.set(key, value);
    }
  }
  return cookies;
}
