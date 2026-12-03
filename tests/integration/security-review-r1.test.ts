import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const SYNTHETIC_STAFF_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '100000000000000001',
  'synthetic_staff_webhook_token_value',
].join('/');
const SYNTHETIC_ALERT_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '100000000000000002',
  'synthetic_alert_webhook_token_value',
].join('/');

describe('Release 1 security review negative tests (T-089 / SECURITY.md §8, §10, §12)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces global read_only_mode kill switch across all state-changing /api/* routes while keeping reads live', async () => {
    await testEnv.DB.prepare(
      `INSERT INTO flags (key, value, updated_by, updated_at)
       VALUES ('read_only_mode', 'true', 'owner-cli', 1764770000)`,
    ).run();

    const guestEnabledConfig = {
      ...hubConfig,
      channels: { ...hubConfig.channels, lobby: '100000000000000099' },
      modules: { ...hubConfig.modules, guestChat: true },
    };
    const app = createApp({ hubConfig: guestEnabledConfig });
    const baseEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_r1_review',
      TURNSTILE_SECRET: 'synthetic_turnstile_secret',
      WEBHOOK_TAMU: SYNTHETIC_STAFF_WEBHOOK,
    };

    const formPost = await app.request(
      'https://barudakwaluh.netlify.app/api/forms/contact',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({}),
      },
      baseEnv,
    );
    expect(formPost.status).toBe(503);
    expect(formPost.headers.get('retry-after')).toBe('60');

    const guestPost = await app.request(
      'https://barudakwaluh.netlify.app/api/guest/session',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({}),
      },
      baseEnv,
    );
    expect(guestPost.status).toBe(503);
    expect(guestPost.headers.get('retry-after')).toBe('60');

    // Read-only endpoints (/api/health and /join) remain operational during read-only mode.
    const health = await app.request(
      'https://barudakwaluh.netlify.app/api/health',
      undefined,
      baseEnv,
    );
    expect(health.status).toBe(200);

    const join = await app.request('https://barudakwaluh.netlify.app/join', undefined, baseEnv);
    expect(join.status).toBe(302);
  });

  it('records rate_limit_hit security_events without storing raw IPs and alerts staff on webhook 404 without leaking secrets', async () => {
    const now = 1_764_770_000;
    const alertBodies: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('challenges.cloudflare.com/turnstile')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/webhooks/100000000000000001/')) {
        return new Response(JSON.stringify({ message: 'Unknown Webhook', code: 10015 }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/webhooks/100000000000000002/')) {
        alertBodies.push(String(init?.body ?? ''));
        return new Response(null, { status: 204 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const tightConfig = {
      ...hubConfig,
      limits: { ...hubConfig.limits, formsPerWindow: 1 },
    };
    const app = createApp({
      hubConfig: tightConfig,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const envBindings = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: 'synthetic_test_pepper_for_r1_review',
      TURNSTILE_SECRET: 'synthetic_turnstile_secret',
      WEBHOOK_STAFF: SYNTHETIC_STAFF_WEBHOOK,
      WEBHOOK_STAFFALERT: SYNTHETIC_ALERT_WEBHOOK,
    };

    const validBody = JSON.stringify({
      name: 'Nadia',
      subject: 'Pertanyaan aturan',
      message: 'Halo staff, apakah channel bantuan selalu terbuka?',
      turnstileToken: 'synthetic-turnstile-token-ok',
    });

    // First submit triggers webhook 404 -> queues to outbox, logs webhook_failure, alerts staff.
    const first = await app.request(
      'https://barudakwaluh.netlify.app/api/forms/contact',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: validBody,
      },
      envBindings,
    );
    expect(first.status).toBe(202);
    const firstText = await first.text();
    expect(firstText).not.toContain('synthetic_staff_webhook_token_value');
    expect(alertBodies).toHaveLength(1);
    expect(alertBodies[0]).toContain('404');
    expect(alertBodies[0]).not.toContain('synthetic_staff_webhook_token_value');

    // Second submit from same IP hits formsPerWindow=1 -> 429 + rate_limit_hit event without raw IP.
    const second = await app.request(
      'https://barudakwaluh.netlify.app/api/forms/contact',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barudakwaluh.netlify.app',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.42',
        },
        body: validBody,
      },
      envBindings,
    );
    expect(second.status).toBe(429);

    const events = await testEnv.DB.prepare(
      'SELECT kind, detail FROM security_events ORDER BY id ASC',
    ).all<{ kind: string; detail: string | null }>();
    const kinds = events.results.map((row) => row.kind);
    expect(kinds).toContain('webhook_failure');
    expect(kinds).toContain('rate_limit_hit');

    const serializedEvents = JSON.stringify(events.results);
    expect(serializedEvents).not.toContain('203.0.113.42');
    expect(serializedEvents).not.toContain('synthetic_staff_webhook_token_value');
  });

  it('purges expired rate_limits hourly and expired security_events (90d) and audit_log (1y) at daily midnight', async () => {
    // 2026-12-03T17:00:00Z = 2026-12-04 00:00 WIB (triggers hourly_maintenance + daily_midnight).
    const nowMs = Date.UTC(2026, 11, 3, 17, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    await testEnv.DB.prepare(
      'INSERT INTO rate_limits (bucket_key, count, window_start, expires_at) VALUES (?1, 3, ?2, ?3)',
    )
      .bind('forms:expired_bucket', nowSec - 7200, nowSec - 60)
      .run();
    await testEnv.DB.prepare(
      'INSERT INTO security_events (kind, user_id, detail, created_at) VALUES (?1, NULL, NULL, ?2)',
    )
      .bind('rate_limit_hit', nowSec - 91 * 86_400)
      .run();
    await testEnv.DB.prepare(
      'INSERT INTO audit_log (actor_id, action, target, detail, created_at) VALUES (?1, ?2, NULL, NULL, ?3)',
    )
      .bind('100000000000000001', 'flag_update', nowSec - 366 * 86_400)
      .run();

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            id: hubConfig.discord.guildId,
            name: 'Barudak Waluh',
            presence_count: 1,
            channels: [],
            members: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    await runScheduledTick({
      scheduledTimeMs: nowMs,
      config: hubConfig,
      env: { ENVIRONMENT: 'local' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });

    const rlCount = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM rate_limits').first<{
      n: number;
    }>();
    const secCount = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM security_events').first<{
      n: number;
    }>();
    const auditCount = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first<{
      n: number;
    }>();

    expect(rlCount?.n).toBe(0);
    expect(secCount?.n).toBe(0);
    expect(auditCount?.n).toBe(0);
  });
});
