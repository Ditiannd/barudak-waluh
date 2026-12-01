import { describe, expect, it } from 'vitest';
import { createHealthPayload, HealthResponseSchema } from '@barudak-waluh/shared';

describe('shared health contract', () => {
  it('builds a valid health response payload', () => {
    const payload = createHealthPayload('0.1.0', new Date('2026-12-01T00:00:00.000Z'));
    const parsed = HealthResponseSchema.parse(payload);
    expect(parsed).toEqual({
      ok: true,
      version: '0.1.0',
      time: '2026-12-01T00:00:00.000Z',
    });
  });
});
