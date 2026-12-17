import { describe, expect, it } from 'vitest';
import {
  AUDIT_LOG_DEFAULT_LIMIT,
  AUDIT_LOG_DEFAULT_PAGE,
  AUDIT_LOG_MAX_LIMIT,
  AUDIT_LOG_MAX_PAGE,
  AuditLogEntrySchema,
  AuditLogQuerySchema,
  AuditLogResponseSchema,
} from '@barudak-waluh/shared';
import { redactAuditDetails, redactAuditText } from '../../apps/api/src/routes/audit-log';

describe('Audit log shared schemas and redaction (T-052 / H4)', () => {
  it('applies defaults and accepts valid pagination and string filters', () => {
    const defaults = AuditLogQuerySchema.parse({});
    expect(defaults).toEqual({
      page: AUDIT_LOG_DEFAULT_PAGE,
      limit: AUDIT_LOG_DEFAULT_LIMIT,
      action: undefined,
      actorId: undefined,
      targetId: undefined,
    });

    const parsed = AuditLogQuerySchema.parse({
      page: '2',
      limit: '25',
      action: 'mod_timeout',
      actorId: '200000000000005002',
      targetId: '200000000000005004',
    });
    expect(parsed).toEqual({
      page: 2,
      limit: 25,
      action: 'mod_timeout',
      actorId: '200000000000005002',
      targetId: '200000000000005004',
    });

    const systemActor = AuditLogQuerySchema.parse({
      page: '',
      limit: '',
      actorId: 'scheduler',
      targetId: 'guest_chat_closed',
    });
    expect(systemActor.page).toBe(1);
    expect(systemActor.limit).toBe(20);
    expect(systemActor.actorId).toBe('scheduler');
    expect(systemActor.targetId).toBe('guest_chat_closed');
  });

  it('rejects out-of-range pagination, numeric Discord IDs (R5), invalid actions, and unknown params', () => {
    expect(AuditLogQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ page: '-1' }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ page: String(AUDIT_LOG_MAX_PAGE + 1) }).success).toBe(
      false,
    );
    expect(AuditLogQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ limit: String(AUDIT_LOG_MAX_LIMIT + 1) }).success).toBe(
      false,
    );
    expect(AuditLogQuerySchema.safeParse({ limit: '1.5' }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ page: 'abc' }).success).toBe(false);

    // R5: Discord IDs must strictly be strings, never numbers
    expect(AuditLogQuerySchema.safeParse({ actorId: Number('200000000000005002') }).success).toBe(
      false,
    );
    expect(AuditLogQuerySchema.safeParse({ targetId: Number('200000000000005004') }).success).toBe(
      false,
    );
    expect(AuditLogQuerySchema.safeParse({ actorId: '123' }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ actorId: 'bad' }).success).toBe(false);

    // SQL-like injection or malformed characters in action/targetId
    expect(AuditLogQuerySchema.safeParse({ action: "mod_ban' OR 1=1--" }).success).toBe(false);
    expect(AuditLogQuerySchema.safeParse({ targetId: 'bad\u0000target' }).success).toBe(false);

    // Unknown query parameter rejected by .strict()
    expect(AuditLogQuerySchema.safeParse({ unexpected: '1' }).success).toBe(false);
  });

  it('validates AuditLogEntrySchema and AuditLogResponseSchema with string IDs only', () => {
    const entry = AuditLogEntrySchema.parse({
      id: 42,
      actorId: '200000000000005002',
      action: 'mod_timeout',
      target: '200000000000005004',
      details: { reason: 'Spam berulang', durationSeconds: 600 },
      createdAt: '2026-12-17T10:00:00.000Z',
    });
    expect(entry.actorId).toBe('200000000000005002');

    // Numeric actorId rejected
    expect(
      AuditLogEntrySchema.safeParse({
        ...entry,
        actorId: Number('200000000000005002'),
      }).success,
    ).toBe(false);

    const response = AuditLogResponseSchema.parse({
      entries: [entry],
      pagination: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
        hasPrev: false,
        hasNext: false,
      },
      filters: {
        action: 'mod_timeout',
        actorId: null,
        targetId: null,
      },
      availableActions: ['mod_timeout'],
    });
    expect(response.entries).toHaveLength(1);
    expect(response.pagination.totalPages).toBe(1);
  });

  it('redacts tokens, webhook URLs, emails, raw IPv4 addresses, and sensitive keys in audit details', () => {
    const syntheticWebhook = [
      'https://discord.com/api',
      'webhooks',
      '100000000000000009',
      'synthetic_test_only_hook',
    ].join('/');
    const syntheticTriple = ['A'.repeat(24), 'B'.repeat(6), 'C'.repeat(27)].join('.');

    const redacted = redactAuditDetails(
      JSON.stringify({
        reason: `Checked ${syntheticWebhook} from 203.0.113.42 by user@example.test`,
        token: 'synthetic_secret_value',
        authorization: 'Bearer synthetic_bearer_value',
        email: 'member@example.test',
        ip: '198.51.100.7',
        nested: { note: `ref ${syntheticTriple}` },
        durationSeconds: 600,
      }),
    );

    expect(redacted).not.toBeNull();
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('synthetic_test_only_hook');
    expect(serialized).not.toContain('synthetic_secret_value');
    expect(serialized).not.toContain('synthetic_bearer_value');
    expect(serialized).not.toContain(syntheticTriple);
    expect(serialized).not.toContain('user@example.test');
    expect(serialized).not.toContain('member@example.test');
    expect(serialized).not.toContain('203.0.113.42');
    expect(serialized).not.toContain('198.51.100.7');
    expect(redacted?.durationSeconds).toBe(600);

    // Non-JSON / truncated fallback is still redacted cleanly
    const truncated = redactAuditDetails(`truncated text Bot synthetic_tok_value 192.0.2.5`);
    expect(truncated).toEqual({
      summary: expect.not.stringContaining('synthetic_tok_value'),
    });
    expect(String(truncated?.summary ?? '')).not.toContain('192.0.2.5');
    expect(redactAuditDetails(null)).toBeNull();
    expect(redactAuditText('Hello\u202Eworld')).toBe('Hello world');
  });
});
