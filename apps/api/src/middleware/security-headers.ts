import type { MiddlewareHandler } from 'hono';

/** Strict baseline CSP from docs/SECURITY.md section 7. */
export const BASE_CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net",
  "font-src 'self'",
  "connect-src 'self' https://discord.com https://api.lanyard.rest",
  'frame-src https://challenges.cloudflare.com',
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

/** Mandatory HTTP security headers applied on every Worker response (docs/SECURITY.md section 7). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': BASE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isApiPath(pathname: string): boolean {
  return (
    matchesPrefix(pathname, '/api') ||
    matchesPrefix(pathname, '/auth') ||
    matchesPrefix(pathname, '/discord') ||
    matchesPrefix(pathname, '/internal')
  );
}

function isNoIndexPath(pathname: string): boolean {
  return (
    matchesPrefix(pathname, '/dashboard') ||
    matchesPrefix(pathname, '/api') ||
    matchesPrefix(pathname, '/auth') ||
    matchesPrefix(pathname, '/tokens')
  );
}

/** Clones a Response (supporting immutable ASSETS responses) and applies security headers. */
export function applySecurityHeaders(response: Response, pathname: string): Response {
  const mutable = new Response(response.body, response);

  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    mutable.headers.set(header, value);
  }

  if (matchesPrefix(pathname, '/auth')) {
    mutable.headers.set('Referrer-Policy', 'no-referrer');
    mutable.headers.set('Cache-Control', 'no-store');
  }

  if (isApiPath(pathname)) {
    mutable.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  }

  if (isNoIndexPath(pathname)) {
    mutable.headers.set('X-Robots-Tag', 'noindex');
  }

  if (!mutable.headers.has('Cache-Control')) {
    mutable.headers.set('Cache-Control', 'no-store');
  }

  // Enforce same-origin policy: never emit wildcard CORS.
  mutable.headers.delete('Access-Control-Allow-Origin');
  return mutable;
}

/** Hono middleware that enforces docs/SECURITY.md section 7 headers on every response. */
export const securityHeadersMiddleware: MiddlewareHandler = async (c, next) => {
  await next();
  const pathname = new URL(c.req.url).pathname;
  c.res = applySecurityHeaders(c.res, pathname);
};
