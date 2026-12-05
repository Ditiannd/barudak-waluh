import { describe, expect, it } from 'vitest';
import { BASE_CSP, buildCspHeader } from '@barudak-waluh/shared';
import {
  COOKIE_MAX_AGE_SECONDS,
  getSecurityCookieName,
  parseCookieHeader,
  serializeClearSecurityCookie,
  serializeSecurityCookie,
} from '../../apps/api/src/lib/cookies';
import { computeSha256Hash, inspectBuiltHtmlForCsp } from '../../scripts/sync-csp.mjs';

describe('strict CSP builder and Astro inline hash validator (T-080)', () => {
  it('builds strict CSP with validated SHA-256 hashes and rejects unsafe directives', () => {
    const sampleHash = computeSha256Hash(
      'astro-island,astro-slot,astro-static-slot{display:contents}',
    );
    const csp = buildCspHeader({
      scriptHashes: [sampleHash],
      styleHashes: [sampleHash],
    });

    expect(BASE_CSP).not.toContain('unsafe-inline');
    expect(BASE_CSP).not.toContain('unsafe-eval');
    expect(csp).toContain(`script-src 'self' https://challenges.cloudflare.com '${sampleHash}'`);
    expect(csp).toContain(`style-src 'self' '${sampleHash}'`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(
      'frame-src https://challenges.cloudflare.com https://open.spotify.com https://www.youtube-nocookie.com',
    );
    expect(csp).toContain("object-src 'none'");

    expect(() => buildCspHeader({ scriptHashes: ["'unsafe-inline'"] })).toThrow(/Invalid CSP/);
    expect(() => buildCspHeader({ styleHashes: ['sha256-short'] })).toThrow(/Invalid CSP/);
  });

  it('allows only verified Astro hydration blocks and rejects author inline scripts/styles/events', () => {
    const validHtml = [
      '<!doctype html><html><head>',
      '<style>astro-island,astro-slot,astro-static-slot{display:contents}</style>',
      '<script>(function(){(self.Astro||(self.Astro={})).visible=()=>{};window.dispatchEvent(new Event(`astro:visible`))})();</script>',
      '</head><body><main class="ok">Hello</main></body></html>',
    ].join('');

    const cleanReport = inspectBuiltHtmlForCsp(validHtml, 'index.html');
    expect(cleanReport.violations).toEqual([]);
    expect(cleanReport.scriptHashes).toHaveLength(1);
    expect(cleanReport.styleHashes).toHaveLength(1);

    const badHtml = [
      '<!doctype html><html><head>',
      '<style>body { color: red; }</style>',
      '<script>alert(1)</script>',
      '</head><body><div style="color:red" onclick="alert(1)">Bad</div></body></html>',
    ].join('');

    const badReport = inspectBuiltHtmlForCsp(badHtml, 'bad.html');
    expect(badReport.violations.length).toBeGreaterThanOrEqual(4);
    expect(badReport.violations.some((v) => v.includes('inline <script>'))).toBe(true);
    expect(badReport.violations.some((v) => v.includes('inline <style>'))).toBe(true);
    expect(badReport.violations.some((v) => v.includes('style='))).toBe(true);
    expect(badReport.violations.some((v) => v.includes('event handler'))).toBe(true);
  });
});

describe('strict __Host- cookie serialization and parsing (T-080 / SECURITY.md §7)', () => {
  it('enforces __Host- prefix, Secure, HttpOnly, SameSite=Lax, Path=/, and no Domain in production', () => {
    const sessionCookie = serializeSecurityCookie({
      kind: 'session',
      value: 'opaque_random_token_123456',
      maxAgeSeconds: COOKIE_MAX_AGE_SECONDS.memberIdle,
      environment: 'production',
      isHttps: true,
    });

    expect(sessionCookie).toBe(
      `__Host-session=opaque_random_token_123456; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${COOKIE_MAX_AGE_SECONDS.memberIdle}`,
    );
    expect(sessionCookie).not.toContain('Domain=');

    const clearGuest = serializeClearSecurityCookie('guest', {
      environment: 'production',
      isHttps: true,
    });
    expect(clearGuest).toBe('__Host-guest=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0');

    // Plain HTTP is rejected outside local development
    expect(() =>
      getSecurityCookieName('session', { environment: 'production', isHttps: false }),
    ).toThrow(/HTTPS/);

    // Plain HTTP local dev drops __Host- and Secure only in local mode
    const localCookie = serializeSecurityCookie({
      kind: 'oauth',
      value: 'local_state_abc',
      maxAgeSeconds: COOKIE_MAX_AGE_SECONDS.oauth,
      environment: 'local',
      isHttps: false,
    });
    expect(localCookie).toBe('oauth=local_state_abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=600');
  });

  it('rejects cookie header injection characters and ignores prototype-pollution keys', () => {
    expect(() =>
      serializeSecurityCookie({
        kind: 'guest',
        value: 'abc; Domain=evil.example',
        maxAgeSeconds: 60,
        environment: 'production',
        isHttps: true,
      }),
    ).toThrow(/forbidden characters/);

    expect(() =>
      serializeSecurityCookie({
        kind: 'guest',
        value: 'abc\r\nSet-Cookie: evil=1',
        maxAgeSeconds: 60,
        environment: 'production',
        isHttps: true,
      }),
    ).toThrow(/forbidden characters/);

    const parsed = parseCookieHeader(
      '__Host-session=tok1; __proto__=bad; constructor=bad; __Host-guest=g2',
    );
    expect(parsed.get('__Host-session')).toBe('tok1');
    expect(parsed.get('__Host-guest')).toBe('g2');
    expect(parsed.has('__proto__')).toBe(false);
    expect(parsed.has('constructor')).toBe(false);
  });
});
