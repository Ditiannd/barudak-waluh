import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { checkQuotaThreshold, runMonitoredJob } from '../../apps/api/src/lib/monitoring';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SYNTHETIC_WEBHOOK = [
  'https://discord.com',
  'api/webhooks/100000000000000012',
  'synthetic_monitoring_token_98765',
].join('/');

describe('Monitoring, health route integration, quota and failed-job alerts (T-088)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 200 with D1 health ok when healthy, and 503 + staff alert when D1 probe fails', async () => {
    const mockFetch = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: '100000000000000901' }), { status: 200 }),
    );
    const app = createApp({ fetchFn: mockFetch, sleepFn: async () => {} });

    const okRes = await app.request('https://barudakwaluh.example.com/api/health', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK,
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; checks: { d1: string } };
    expect(okJson.ok).toBe(true);
    expect(okJson.checks.d1).toBe('ok');
    expect(mockFetch).not.toHaveBeenCalled();

    const failingDb = {
      prepare: () => ({
        first: async () => {
          throw new Error('D1 connection lost');
        },
      }),
    } as unknown as D1Database;

    const failRes = await app.request('https://barudakwaluh.example.com/api/health', undefined, {
      ENVIRONMENT: 'local',
      DB: failingDb,
      WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK,
    });
    expect(failRes.status).toBe(503);
    const failJson = (await failRes.json()) as { error: { code: string } };
    expect(failJson.error.code).toBe('UNAVAILABLE');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body ?? '{}')) as {
      allowed_mentions?: { parse?: string[] };
      embeds?: Array<{ title?: string; fields?: Array<{ value?: string }> }>;
    };
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds?.[0]?.title).toContain('CRITICAL');
  });

  it('stays quiet below 70% quota and fires a deduplicated alert at >= 70% free-tier usage', async () => {
    const mockFetch = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: '100000000000000902' }), { status: 200 }),
    );
    const now = 1_764_760_000;

    const under = await checkQuotaThreshold({
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK },
      db: testEnv.DB,
      usage: { workerRequests: 69_000, d1Reads: 1_000_000, d1Writes: 50_000 },
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    expect(under.breached).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();

    const warning = await checkQuotaThreshold({
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK },
      db: testEnv.DB,
      usage: { workerRequests: 72_000, d1Reads: 1_000_000, d1Writes: 50_000 },
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    expect(warning.breached).toBe(true);
    expect(warning.alertResult).toEqual({ sent: true, reason: 'delivered' });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const deduped = await checkQuotaThreshold({
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK },
      db: testEnv.DB,
      usage: { workerRequests: 75_000, d1Reads: 1_000_000, d1Writes: 50_000 },
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now + 60,
    });
    expect(deduped.alertResult).toEqual({ sent: false, reason: 'deduplicated' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('records a security_events row and dispatches a critical alert when a monitored job fails', async () => {
    const mockFetch = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: '100000000000000903' }), { status: 200 }),
    );
    const now = 1_764_761_000;

    const okVal = await runMonitoredJob({
      jobName: 'hourly-snapshot',
      config: hubConfig,
      env: { WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK },
      db: testEnv.DB,
      run: async () => 'done',
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });
    expect(okVal).toBe('done');
    expect(mockFetch).not.toHaveBeenCalled();

    await expect(
      runMonitoredJob({
        jobName: 'hourly-snapshot',
        config: hubConfig,
        env: { WEBHOOK_STAFFALERT: SYNTHETIC_WEBHOOK },
        db: testEnv.DB,
        run: async () => {
          throw new Error('Upstream Discord timeout');
        },
        fetchFn: mockFetch,
        sleepFn: async () => {},
        nowSeconds: () => now,
      }),
    ).rejects.toThrow('Upstream Discord timeout');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const eventRow = await testEnv.DB.prepare(
      'SELECT kind, detail FROM security_events WHERE kind = ?',
    )
      .bind('job_failed')
      .first<{ kind: string; detail: string }>();
    expect(eventRow?.kind).toBe('job_failed');
    expect(eventRow?.detail).toContain('hourly-snapshot');
  });
});
