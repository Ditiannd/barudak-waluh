import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { ApiErrorSchema, FormAcceptedResponseSchema } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { flushOutbox } from '../../apps/api/src/routes/forms';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SYNTHETIC_WEBHOOK_TOKEN = 'synthetic_token_0123456789';
const SYNTHETIC_STAFF_WEBHOOK = [
  'https://discord.com',
  'api/webhooks/100000000000000001',
  SYNTHETIC_WEBHOOK_TOKEN,
].join('/');
const SYNTHETIC_BUGS_WEBHOOK = [
  'https://discord.com',
  'api/webhooks/100000000000000002',
  SYNTHETIC_WEBHOOK_TOKEN,
].join('/');

function makeFormRequest(
  type: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Request {
  return new Request(`https://example.com/api/forms/${type}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://example.com',
      'Sec-Fetch-Site': 'same-origin',
      'CF-Connecting-IP': '203.0.113.42',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function makeWorkerEnv(overrides: Record<string, unknown> = {}) {
  return {
    DB: testEnv.DB,
    ENVIRONMENT: 'local',
    SESSION_PEPPER: 'synthetic-pepper-value-32-bytes-min',
    TURNSTILE_SECRET: 'synthetic-turnstile-secret-value',
    WEBHOOK_STAFF: SYNTHETIC_STAFF_WEBHOOK,
    WEBHOOK_BUGS: SYNTHETIC_BUGS_WEBHOOK,
    ...overrides,
  };
}

describe('POST /api/forms/:type relay, Turnstile, rate limit, and outbox (T-010 / F1)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('verifies Turnstile, delivers sanitized webhook embed with allowed_mentions none, and returns 202', async () => {
    let capturedWebhookBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return new Response(
          JSON.stringify({ success: true, hostname: 'example.com', action: 'form:contact' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://discord.com/api/v10/webhooks/100000000000000001/')) {
        capturedWebhookBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: '100000000000000099' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected upstream URL: ${url}`);
    });

    const app = createApp({ fetchFn: fetchMock, sleepFn: async () => {} });
    const res = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'valid-token-1',
        name: 'Pengunjung @everyone',
        subject: 'Pertanyaan server',
        message: 'Halo @here, mau tanya cara ikut mabar!',
      }),
      makeWorkerEnv(),
    );

    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const rawResponseText = await res.text();
    expect(rawResponseText).not.toContain(SYNTHETIC_WEBHOOK_TOKEN);
    const body = FormAcceptedResponseSchema.parse(JSON.parse(rawResponseText));
    expect(body).toEqual({ accepted: true, delivered: true, queued: false });

    expect(capturedWebhookBody).toBeDefined();
    expect(capturedWebhookBody?.allowed_mentions).toEqual({ parse: [] });
    expect(JSON.stringify(capturedWebhookBody)).not.toContain('@everyone');
    expect(JSON.stringify(capturedWebhookBody)).not.toContain('@here');

    // Verify raw IP address is never stored in D1 rate_limits table (SECURITY.md §10)
    const rateRows = await testEnv.DB.prepare('SELECT bucket_key, count FROM rate_limits').all<{
      bucket_key: string;
      count: number;
    }>();
    expect(rateRows.results).toHaveLength(1);
    expect(rateRows.results[0]?.bucket_key).not.toContain('203.0.113.42');
    expect(rateRows.results[0]?.count).toBe(1);
  });

  it('queues submission in D1 outbox without webhook URL when Discord fails, and flushes on retry', async () => {
    let discordAvailable = false;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (!discordAvailable) {
        return new Response('discord outage', { status: 503 });
      }
      return new Response(JSON.stringify({ id: '100000000000000100' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp({ fetchFn: fetchMock, sleepFn: async () => {} });
    const workerEnv = makeWorkerEnv();
    const res = await app.fetch(
      makeFormRequest('bug', {
        turnstileToken: 'valid-token-2',
        title: 'Button glitch',
        steps: 'Click the live status refresh button twice quickly.',
      }),
      workerEnv,
    );

    expect(res.status).toBe(202);
    const rawResponseText = await res.text();
    expect(rawResponseText).not.toContain(SYNTHETIC_WEBHOOK_TOKEN);
    expect(FormAcceptedResponseSchema.parse(JSON.parse(rawResponseText))).toEqual({
      accepted: true,
      delivered: false,
      queued: true,
    });

    const queued = await testEnv.DB.prepare(
      'SELECT webhook_key, payload, attempts FROM outbox',
    ).all<{ webhook_key: string; payload: string; attempts: number }>();
    expect(queued.results).toHaveLength(1);
    expect(queued.results[0]?.webhook_key).toBe('bugs');
    expect(queued.results[0]?.payload).not.toContain(SYNTHETIC_WEBHOOK_TOKEN);
    expect(queued.results[0]?.attempts).toBe(1);

    // Now Discord recovers and flushOutbox delivers and deletes the queued row.
    discordAvailable = true;
    const flushed = await flushOutbox({
      db: testEnv.DB,
      config: hubConfig,
      env: workerEnv,
      appVersion: '0.1.0',
      fetchFn: fetchMock,
      sleepFn: async () => {},
    });
    expect(flushed).toEqual({ processed: 1, delivered: 1, retried: 0 });

    const afterFlush = await testEnv.DB.prepare('SELECT id FROM outbox').all();
    expect(afterFlush.results).toHaveLength(0);
  });

  it('enforces per-IP rate limit (5 per 10 min) and returns 429 RATE_LIMITED with Retry-After', async () => {
    const now = 1_700_000_000;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: '100000000000000101' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp({
      fetchFn: fetchMock,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    for (let i = 0; i < 5; i += 1) {
      const okRes = await app.fetch(
        makeFormRequest('contact', {
          turnstileToken: `tok-${i}`,
          name: 'User',
          subject: 'Hello',
          message: 'This is a valid test contact message.',
        }),
        makeWorkerEnv(),
      );
      expect(okRes.status).toBe(202);
    }

    const sixth = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'tok-6',
        name: 'User',
        subject: 'Hello',
        message: 'This sixth request must be rate limited.',
      }),
      makeWorkerEnv(),
    );
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThan(0);
    const errBody = ApiErrorSchema.parse(await sixth.json());
    expect(errBody.error.code).toBe('RATE_LIMITED');
    expect(errBody.error.retryAfter).toBeGreaterThan(0);
  });

  it('blocks cross-origin POST, oversize >16 KB body, unknown fields, failed Turnstile, and missing secrets', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });

    const app = createApp({ fetchFn: fetchMock, sleepFn: async () => {} });

    // Cross-origin POST -> 403
    const crossOrigin = await app.fetch(
      makeFormRequest(
        'contact',
        {
          turnstileToken: 'tok-1',
          name: 'Attacker',
          subject: 'CSRF',
          message: 'Cross origin submission attempt.',
        },
        { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
      ),
      makeWorkerEnv(),
    );
    expect(crossOrigin.status).toBe(403);
    expect(ApiErrorSchema.parse(await crossOrigin.json()).error.code).toBe('FORBIDDEN');

    // Oversize >16 KB body -> 413
    const oversize = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'tok-1',
        name: 'Big',
        subject: 'Big body',
        message: 'A'.repeat(20_000),
      }),
      makeWorkerEnv(),
    );
    expect(oversize.status).toBe(413);
    expect(ApiErrorSchema.parse(await oversize.json()).error.code).toBe('BAD_REQUEST');

    // Unknown field -> 400
    const unknownField = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'tok-1',
        name: 'User',
        subject: 'Hello',
        message: 'Valid length message body.',
        adminOverride: true,
      }),
      makeWorkerEnv(),
    );
    expect(unknownField.status).toBe(400);
    expect(ApiErrorSchema.parse(await unknownField.json()).error.code).toBe('BAD_REQUEST');

    // Failed Turnstile -> 403
    const failedTurnstile = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'bad-token',
        name: 'Bot',
        subject: 'Spam',
        message: 'Spam message blocked by Turnstile.',
      }),
      makeWorkerEnv(),
    );
    expect(failedTurnstile.status).toBe(403);
    expect(ApiErrorSchema.parse(await failedTurnstile.json()).error.code).toBe('FORBIDDEN');

    // Missing TURNSTILE_SECRET -> 503 fail closed (never bypass)
    const noSecret = await app.fetch(
      makeFormRequest('contact', {
        turnstileToken: 'tok-1',
        name: 'User',
        subject: 'Hello',
        message: 'Valid length message body.',
      }),
      makeWorkerEnv({ TURNSTILE_SECRET: undefined }),
    );
    expect(noSecret.status).toBe(503);
    expect(ApiErrorSchema.parse(await noSecret.json()).error.code).toBe('UNAVAILABLE');
  });
});
