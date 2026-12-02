import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import worker from '../../apps/api/src/index';
import { ApiErrorSchema, HealthResponseSchema } from '@barudak-waluh/shared';

describe('worker api scaffold and security headers (T-006)', () => {
  it('responds ok on GET /api/health with all required security headers', async () => {
    const response = await SELF.fetch('https://example.com/api/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(response.headers.get('permissions-policy')).toContain('camera=()');
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();

    const body = HealthResponseSchema.parse(await response.json());
    expect(body.ok).toBe(true);
  });

  it('returns 404 JSON error envelope with security headers on unknown /api route', async () => {
    const response = await SELF.fetch('https://example.com/api/nonexistent');
    expect(response.status).toBe(404);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('applies no-referrer on /auth/* routes and fails closed across Worker routes in production', async () => {
    const authRes = await worker.fetch(new Request('https://example.com/auth/unknown'), {});
    expect(authRes.status).toBe(404);
    expect(authRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(authRes.headers.get('x-robots-tag')).toBe('noindex');
    expect(authRes.headers.get('cache-control')).toBe('no-store');

    const prodAuthRes = await worker.fetch(new Request('https://example.com/auth/login'), {
      ENVIRONMENT: 'production',
    });
    expect(prodAuthRes.status).toBe(503);
    expect(prodAuthRes.headers.get('referrer-policy')).toBe('no-referrer');
    const body = ApiErrorSchema.parse(await prodAuthRes.json());
    expect(body.error.code).toBe('UNAVAILABLE');
  });

  it('fails closed with 503 when ENVIRONMENT=production has unresolved config and hides /tokens', async () => {
    const response = await worker.fetch(new Request('https://example.com/api/health'), {
      ENVIRONMENT: 'production',
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe('UNAVAILABLE');

    const tokensProd = await worker.fetch(new Request('https://example.com/tokens'), {
      ENVIRONMENT: 'production',
    });
    expect(tokensProd.status).toBe(404);
    expect(tokensProd.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('denies cross-origin CORS preflight probes and never emits Access-Control-Allow-* headers (T-080)', async () => {
    const preflightApi = await SELF.fetch('https://example.com/api/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
      },
    });
    expect(preflightApi.status).toBe(403);
    expect(preflightApi.headers.get('access-control-allow-origin')).toBeNull();
    expect(preflightApi.headers.get('access-control-allow-credentials')).toBeNull();
    expect(preflightApi.headers.get('access-control-allow-methods')).toBeNull();
    expect(preflightApi.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ApiErrorSchema.parse(await preflightApi.json()).error.code).toBe('FORBIDDEN');

    const preflightAuth = await SELF.fetch('https://example.com/auth/login', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(preflightAuth.status).toBe(403);
    expect(preflightAuth.headers.get('access-control-allow-origin')).toBeNull();
    expect(preflightAuth.headers.get('referrer-policy')).toBe('no-referrer');
  });
});
