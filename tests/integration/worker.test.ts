import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import worker from '../../apps/api/src/index';
import { ApiErrorSchema, HealthResponseSchema } from '@barudak-waluh/shared';

describe('worker api scaffold', () => {
  it('responds ok on GET /api/health', async () => {
    const response = await SELF.fetch('https://example.com/api/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const body = HealthResponseSchema.parse(await response.json());
    expect(body.ok).toBe(true);
  });

  it('returns 404 JSON error envelope on unknown /api route', async () => {
    const response = await SELF.fetch('https://example.com/api/nonexistent');
    expect(response.status).toBe(404);
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('fails closed with 503 when ENVIRONMENT=production has unresolved config', async () => {
    const response = await worker.fetch(new Request('https://example.com/api/health'), {
      ENVIRONMENT: 'production',
    });
    expect(response.status).toBe(503);
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe('UNAVAILABLE');
  });
});
