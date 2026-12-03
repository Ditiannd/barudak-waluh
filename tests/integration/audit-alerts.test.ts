import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import {
  AUDIT_LOG_RETENTION_SECONDS,
  SECURITY_EVENTS_RETENTION_SECONDS,
  purgeExpiredAuditLog,
  purgeExpiredSecurityEvents,
  recordAuditLog,
  recordSecurityEvent,
} from '../../apps/api/src/lib/audit';
import { sendStaffAlert } from '../../apps/api/src/lib/alerts';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SYNTHETIC_ALERT_TOKEN = 'synthetic_alert_token_12345';
const SYNTHETIC_ALERT_WEBHOOK = [
  'https://discord.com',
  'api/webhooks/100000000000000009',
  SYNTHETIC_ALERT_TOKEN,
].join('/');

describe('audit_log, security_events, retention, and staff alerts (T-084 / SECURITY.md §12)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('records privileged audit_log rows and auth security_events with full secret/PII redaction', async () => {
    const now = 1_700_000_000;
    const savedAudit = await recordAuditLog({
      db: testEnv.DB,
      actorId: '100000000000000001',
      action: 'flag.update',
      target: 'guestChat',
      detail: {
        previous: true,
        next: false,
        cookie: '__Host-session=raw_secret',
        messageContent: 'private message text',
      },
      nowSeconds: () => now,
    });
    expect(savedAudit).toBe(true);

    const savedEvent = await recordSecurityEvent({
      db: testEnv.DB,
      kind: 'login_failure',
      userId: '100000000000000002',
      detail: {
        reason: `Failed Bot my.secret.token on ${SYNTHETIC_ALERT_WEBHOOK}`,
        ip: '203.0.113.10',
        email: 'user@example.com',
      },
      nowSeconds: () => now,
    });
    expect(savedEvent).toBe(true);

    const auditRows = await testEnv.DB.prepare(
      'SELECT actor_id, action, target, detail, created_at FROM audit_log',
    ).all<{
      actor_id: string;
      action: string;
      target: string;
      detail: string;
      created_at: number;
    }>();
    expect(auditRows.results).toHaveLength(1);
    expect(auditRows.results[0]?.actor_id).toBe('100000000000000001');
    expect(auditRows.results[0]?.action).toBe('flag.update');
    expect(auditRows.results[0]?.detail).not.toContain('raw_secret');
    expect(auditRows.results[0]?.detail).not.toContain('private message text');
    expect(auditRows.results[0]?.detail).toContain('[REDACTED]');

    const eventRows = await testEnv.DB.prepare(
      'SELECT kind, user_id, detail, created_at FROM security_events',
    ).all<{ kind: string; user_id: string; detail: string; created_at: number }>();
    expect(eventRows.results).toHaveLength(1);
    expect(eventRows.results[0]?.kind).toBe('login_failure');
    expect(eventRows.results[0]?.user_id).toBe('100000000000000002');
    expect(eventRows.results[0]?.detail).not.toContain('my.secret.token');
    expect(eventRows.results[0]?.detail).not.toContain(SYNTHETIC_ALERT_TOKEN);
    expect(eventRows.results[0]?.detail).not.toContain('203.0.113.10');
    expect(eventRows.results[0]?.detail).not.toContain('user@example.com');
  });

  it('enforces 90-day security_events retention and 1-year audit_log retention', async () => {
    const now = 1_800_000_000;
    await recordSecurityEvent({
      db: testEnv.DB,
      kind: 'rate_limit_hit',
      nowSeconds: () => now - SECURITY_EVENTS_RETENTION_SECONDS - 10,
    });
    await recordSecurityEvent({
      db: testEnv.DB,
      kind: 'login_success',
      nowSeconds: () => now - 60,
    });

    await recordAuditLog({
      db: testEnv.DB,
      actorId: '100000000000000001',
      action: 'member.timeout',
      nowSeconds: () => now - AUDIT_LOG_RETENTION_SECONDS - 10,
    });
    await recordAuditLog({
      db: testEnv.DB,
      actorId: '100000000000000001',
      action: 'member.kick',
      nowSeconds: () => now - 60,
    });

    expect(await purgeExpiredSecurityEvents(testEnv.DB, now)).toBe(1);
    expect(await purgeExpiredAuditLog(testEnv.DB, now)).toBe(1);

    const remainingEvents = await testEnv.DB.prepare('SELECT kind FROM security_events').all<{
      kind: string;
    }>();
    expect(remainingEvents.results.map((r) => r.kind)).toEqual(['login_success']);

    const remainingAudits = await testEnv.DB.prepare('SELECT action FROM audit_log').all<{
      action: string;
    }>();
    expect(remainingAudits.results.map((r) => r.action)).toEqual(['member.kick']);
  });

  it('delivers redacted staff alert embeds with allowed_mentions none and deduplicates bursts', async () => {
    let now = 1_700_000_000;
    let capturedBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toContain('/api/v10/webhooks/100000000000000009/');
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: '100000000000000777' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const first = await sendStaffAlert({
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_ALERT_WEBHOOK },
      db: testEnv.DB,
      kind: 'bot_token_rejected',
      severity: 'critical',
      summary: 'Discord rejected @everyone bot token on /api/status',
      detail: { status: 401, token: 'Bot secret.value.here' },
      dedupeWindowSeconds: 300,
      fetchFn: fetchMock,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    expect(first).toEqual({ sent: true, reason: 'delivered' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedBody?.allowed_mentions).toEqual({ parse: [] });
    expect(JSON.stringify(capturedBody)).not.toContain('@everyone');
    expect(JSON.stringify(capturedBody)).not.toContain('secret.value.here');
    expect(JSON.stringify(capturedBody)).not.toContain(SYNTHETIC_ALERT_TOKEN);

    // Repeat alert within 300 s cooldown is deduplicated (no extra webhook call)
    now += 60;
    const second = await sendStaffAlert({
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_ALERT_WEBHOOK },
      db: testEnv.DB,
      kind: 'bot_token_rejected',
      severity: 'critical',
      summary: 'Duplicate burst alert',
      dedupeWindowSeconds: 300,
      fetchFn: fetchMock,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    expect(second).toEqual({ sent: false, reason: 'deduplicated' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Unconfigured staffAlert webhook degrades gracefully without throwing
    now += 400;
    const unconfigured = await sendStaffAlert({
      config: hubConfig,
      env: {},
      db: testEnv.DB,
      kind: 'quota_warning',
      severity: 'warning',
      summary: 'Quota exceeded 70%',
      fetchFn: fetchMock,
      nowSeconds: () => now,
    });
    expect(unconfigured).toEqual({ sent: false, reason: 'unconfigured' });
  });
});
