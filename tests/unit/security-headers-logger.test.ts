import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../apps/api/src/lib/logger';
import { AppError, mapErrorToEnvelope } from '../../apps/api/src/lib/errors';
import { DiscordApiError } from '../../apps/api/src/discord/client';
import { CacheUnavailableError } from '../../apps/api/src/cache/d1-cache';
import { BASE_CSP, SECURITY_HEADERS } from '../../apps/api/src/middleware/security-headers';

describe('structured logger with secret and content redaction (T-006)', () => {
  it('emits structured JSON and redacts sensitive keys, tokens, and webhook URLs', () => {
    const lines: string[] = [];
    const logger = createLogger({
      requestId: 'req-123',
      sink: (line) => lines.push(line),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
    });

    logger.warn('upstream_failed', {
      authorization: 'Bot secret-value',
      cookie: '__Host-session=abc',
      messageContent: 'private chat text',
      detail:
        'Failed Bot my.secret.token calling https://discord.com/api/webhooks/1542413934403915891/testonly',
      status: 502,
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(parsed.level).toBe('warn');
    expect(parsed.event).toBe('upstream_failed');
    expect(parsed.requestId).toBe('req-123');
    expect(parsed.time).toBe('2026-12-02T00:00:00.000Z');

    const fields = parsed.fields as Record<string, unknown>;
    expect(fields.authorization).toBe('[REDACTED]');
    expect(fields.cookie).toBe('[REDACTED]');
    expect(fields.messageContent).toBe('[REDACTED]');
    expect(fields.status).toBe(502);
    expect(String(fields.detail)).not.toContain('my.secret.token');
    expect(String(fields.detail)).not.toContain('testonly');
    expect(String(fields.detail)).toContain('[REDACTED]');
  });
});

describe('central error envelope mapper (T-006)', () => {
  it('maps AppError, DiscordApiError, CacheUnavailableError, and unknown errors safely', () => {
    const appRes = mapErrorToEnvelope(
      new AppError({ status: 400, code: 'BAD_REQUEST', message: 'Invalid query parameter' }),
    );
    expect(appRes).toEqual({
      status: 400,
      body: { error: { code: 'BAD_REQUEST', message: 'Invalid query parameter' } },
      retryAfter: undefined,
    });

    const discordRes = mapErrorToEnvelope(
      new DiscordApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Rate limited',
        retryAfter: 12,
      }),
    );
    expect(discordRes).toEqual({
      status: 429,
      body: {
        error: { code: 'RATE_LIMITED', message: 'Upstream rate limit reached', retryAfter: 12 },
      },
      retryAfter: 12,
    });

    const cacheRes = mapErrorToEnvelope(new CacheUnavailableError('Stale expired', 20));
    expect(cacheRes).toEqual({
      status: 503,
      body: {
        error: { code: 'UNAVAILABLE', message: 'Service temporarily unavailable', retryAfter: 20 },
      },
      retryAfter: 20,
    });

    const unknownRes = mapErrorToEnvelope(new Error('SQLITE_ERROR: internal table details'));
    expect(unknownRes.status).toBe(500);
    expect(unknownRes.body.error.code).toBe('INTERNAL');
    expect(unknownRes.body.error.message).not.toContain('SQLITE_ERROR');
  });
});

describe('CSP and static _headers parity (T-006)', () => {
  it('keeps apps/web/public/_headers aligned with strict CSP and noindex rules', () => {
    const headersPath = join(process.cwd(), 'apps/web/public/_headers');
    expect(existsSync(headersPath)).toBe(true);
    const content = readFileSync(headersPath, 'utf8');

    expect(content).toContain(`Content-Security-Policy: ${BASE_CSP}`);
    expect(content).toContain(
      `Strict-Transport-Security: ${SECURITY_HEADERS['Strict-Transport-Security']}`,
    );
    expect(content).toContain('X-Content-Type-Options: nosniff');
    expect(content).toContain('X-Robots-Tag: noindex');
    expect(content).not.toContain('unsafe-inline');
    expect(content).not.toContain('unsafe-eval');
    expect(content).not.toContain('Access-Control-Allow-Origin: *');
  });
});
