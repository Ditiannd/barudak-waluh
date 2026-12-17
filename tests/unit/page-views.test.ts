import { describe, expect, it } from 'vitest';
import {
  OwnerPageViewsResponseSchema,
  PUBLIC_COUNTER_PATHS,
  RecordPageViewRequestSchema,
  normalizeCounterPath,
} from '@barudak-waluh/shared';

describe('Privacy-friendly page-view counter schemas (BW-18)', () => {
  it('accepts all allow-listed public paths and strips a single trailing slash', () => {
    for (const path of PUBLIC_COUNTER_PATHS) {
      expect(normalizeCounterPath(path)).toBe(path);
      expect(RecordPageViewRequestSchema.safeParse({ path }).success).toBe(true);
    }
    expect(normalizeCounterPath('/en/')).toBe('/en');
    expect(normalizeCounterPath('/privacy/')).toBe('/privacy');
    expect(normalizeCounterPath('/en/contact/')).toBe('/en/contact');
  });

  it('rejects private, API, auth, unknown, and query-bearing paths', () => {
    const disallowed = [
      '/dashboard',
      '/en/dashboard',
      '/api/health',
      '/auth/login',
      '/tokens',
      '/?utm_source=twitter',
      '/privacy?foo=1',
      '/en#live',
      '/unknown-page',
      '',
      'https://barudakwaluh.dpdns.org/',
    ];

    for (const bad of disallowed) {
      expect(normalizeCounterPath(bad)).toBeNull();
      expect(RecordPageViewRequestSchema.safeParse({ path: bad }).success).toBe(false);
    }
  });

  it('rejects extra fields in RecordPageViewRequestSchema and validates OwnerPageViewsResponseSchema', () => {
    expect(RecordPageViewRequestSchema.safeParse({ path: '/', ip: '198.51.100.1' }).success).toBe(
      false,
    );

    const parsed = OwnerPageViewsResponseSchema.parse({
      total7d: 42,
      total30d: 120,
      paths: [
        { path: '/', views7d: 30, views30d: 90 },
        { path: '/en', views7d: 12, views30d: 30 },
      ],
    });
    expect(parsed.total7d).toBe(42);
    expect(parsed.paths).toHaveLength(2);
  });
});
