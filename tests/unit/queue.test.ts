import { describe, expect, it } from 'vitest';
import {
  CreateAppealRequestSchema,
  CreateReportRequestSchema,
  PUBLIC_NOTE_MAX_CHARS,
  UpdateQueueItemRequestSchema,
} from '@barudak-waluh/shared';

describe('Appeals, reports, and staff queue schemas (T-029 / TB-022)', () => {
  it('validates appeal and report payloads and enforces length bounds', () => {
    const appeal = CreateAppealRequestSchema.parse({
      body: '  Saya ingin mengajukan banding karena akun saya sempat dibajak.  ',
    });
    expect(appeal.body).toBe('Saya ingin mengajukan banding karena akun saya sempat dibajak.');

    expect(CreateAppealRequestSchema.safeParse({ body: 'pendek' }).success).toBe(false);

    const report = CreateReportRequestSchema.parse({
      kind: 'report',
      targetUserId: '200000000000006001',
      body: 'Akun ini mengirim spam di channel publik.',
    });
    expect(report.kind).toBe('report');
    expect(report.targetUserId).toBe('200000000000006001');
  });

  it('enforces publicNote 300-character cap and non-empty update payload', () => {
    expect(UpdateQueueItemRequestSchema.safeParse({}).success).toBe(false);

    const valid = UpdateQueueItemRequestSchema.parse({
      status: 'working',
      publicNote: 'Sedang dicek oleh tim staff.',
    });
    expect(valid.status).toBe('working');
    expect(valid.publicNote).toBe('Sedang dicek oleh tim staff.');

    expect(
      UpdateQueueItemRequestSchema.safeParse({
        publicNote: 'a'.repeat(PUBLIC_NOTE_MAX_CHARS + 1),
      }).success,
    ).toBe(false);
  });
});
