import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import { HealthResponseSchema } from '@barudak-waluh/shared';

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
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('NOT_FOUND');
  });
});
