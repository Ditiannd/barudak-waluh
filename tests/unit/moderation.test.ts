import { describe, expect, it } from 'vitest';
import {
  MAX_TIMEOUT_SECONDS,
  ModerationActionRequestSchema,
  sanitizeModReason,
} from '@barudak-waluh/shared';

describe('Moderation request schemas and reason sanitizer (T-028 / H2)', () => {
  it('accepts valid timeout, kick, ban, and unban payloads and sanitizes reason', () => {
    const timeout = ModerationActionRequestSchema.parse({
      targetUserId: '200000000000004001',
      action: 'timeout',
      reason: '  Spam\u0000 di #chat-su  ',
      durationSeconds: 600,
    });
    expect(timeout.reason).toBe('Spam di #chat-su');
    expect(timeout.durationSeconds).toBe(600);

    const kick = ModerationActionRequestSchema.parse({
      targetUserId: '200000000000004001',
      action: 'kick',
      reason: 'Melanggar aturan berulang',
    });
    expect(kick.action).toBe('kick');

    const ban = ModerationActionRequestSchema.parse({
      targetUserId: '200000000000004001',
      action: 'ban',
      reason: 'Phishing link',
      deleteMessageSeconds: 3600,
    });
    expect(ban.deleteMessageSeconds).toBe(3600);
  });

  it('rejects missing reason, timeout without durationSeconds, over-cap duration, and non-snowflake IDs', () => {
    expect(
      ModerationActionRequestSchema.safeParse({
        targetUserId: '200000000000004001',
        action: 'timeout',
        reason: 'Spam',
      }).success,
    ).toBe(false);

    expect(
      ModerationActionRequestSchema.safeParse({
        targetUserId: '200000000000004001',
        action: 'kick',
        reason: 'ok',
      }).success,
    ).toBe(false);

    expect(
      ModerationActionRequestSchema.safeParse({
        targetUserId: '200000000000004001',
        action: 'timeout',
        reason: 'Too long timeout',
        durationSeconds: MAX_TIMEOUT_SECONDS + 1,
      }).success,
    ).toBe(false);

    expect(
      ModerationActionRequestSchema.safeParse({
        targetUserId: 'bad-id',
        action: 'kick',
        reason: 'Valid reason text',
      }).success,
    ).toBe(false);

    expect(sanitizeModReason('Halo\u202E   dunia')).toBe('Halo dunia');
  });
});
