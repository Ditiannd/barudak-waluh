import { describe, expect, it, vi } from 'vitest';
import { z } from '@barudak-waluh/shared';
import {
  DiscordApiError,
  RequestBudget,
  discordFetch,
  redactSensitiveText,
} from '../../apps/api/src/discord/client';

const GuildSchema = z.object({
  id: z.string(),
  name: z.string(),
});

describe('discordFetch client (T-005)', () => {
  it('sends Bot Authorization, DiscordBot User-Agent, and validates JSON with Zod', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: '1542413934403915876', name: 'Barudak Waluh' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await discordFetch({
      path: '/guilds/1542413934403915876',
      botToken: 'synthetic-token',
      schema: GuildSchema,
      userAgentUrl: 'https://barudakwaluh.example.com',
      appVersion: '0.1.0',
      fetchFn: fetchMock,
    });

    expect(result.data).toEqual({ id: '1542413934403915876', name: 'Barudak Waluh' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://discord.com/api/v10/guilds/1542413934403915876');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bot synthetic-token');
    expect(headers.get('User-Agent')).toBe('DiscordBot (https://barudakwaluh.example.com, 0.1.0)');
  });

  it('defaults allowed_mentions to none on write requests (AGENTS.md R7)', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: '1542413934403915899', name: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await discordFetch({
      path: '/channels/1542413934403915891/messages',
      method: 'POST',
      body: { content: 'Halo @everyone' },
      botToken: 'synthetic-token',
      schema: GuildSchema,
      fetchFn: fetchMock,
    });

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      content: 'Halo @everyone',
      allowed_mentions: { parse: [] },
    });
  });

  it('retries HTTP 429 up to twice using Retry-After with jitter and succeeds', async () => {
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'You are being rate limited.',
            retry_after: 0.25,
            global: false,
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '0.25',
              'X-RateLimit-Bucket': 'bucket-a',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '1542413934403915876', name: 'Barudak Waluh' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const result = await discordFetch({
      path: '/guilds/1542413934403915876',
      botToken: 'synthetic-token',
      schema: GuildSchema,
      fetchFn: fetchMock,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      randomFn: () => 0.5,
    });

    expect(result.data.name).toBe('Barudak Waluh');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(250);
  });

  it('fails immediately without sleeping when 429 retry_after exceeds maxRetryWaitMs', async () => {
    const sleepMock = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ message: 'You are being rate limited.', retry_after: 42.3, global: true }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '43',
            'X-RateLimit-Global': 'true',
          },
        },
      ),
    );

    let caught: unknown;
    try {
      await discordFetch({
        path: '/guilds/1542413934403915876',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        maxRetryWaitMs: 2000,
        fetchFn: fetchMock,
        sleepFn: sleepMock,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DiscordApiError);
    const err = caught as DiscordApiError;
    expect(err.status).toBe(429);
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.retryAfter).toBe(43);
    expect(err.isGlobalRateLimit).toBe(true);
    expect(sleepMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry 401/403/404 responses and retries 5xx at most twice', async () => {
    const fetch403 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Forbidden', { status: 403 }));

    await expect(
      discordFetch({
        path: '/guilds/1542413934403915876',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        fetchFn: fetch403,
        sleepFn: async () => {},
      }),
    ).rejects.toMatchObject({ status: 403, code: 'UPSTREAM_ERROR' });
    expect(fetch403).toHaveBeenCalledTimes(1);

    const fetch502 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Bad Gateway', { status: 502 }));

    await expect(
      discordFetch({
        path: '/guilds/1542413934403915876',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        fetchFn: fetch502,
        sleepFn: async () => {},
        randomFn: () => 0,
      }),
    ).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_ERROR' });
    expect(fetch502).toHaveBeenCalledTimes(3);
  });

  it('enforces relative Discord paths, bot token presence, and the 10-subrequest budget', async () => {
    await expect(
      discordFetch({
        path: 'https://evil.example/steal',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        fetchFn: vi.fn<typeof fetch>(),
      }),
    ).rejects.toBeInstanceOf(DiscordApiError);

    await expect(
      discordFetch({
        path: '/guilds/../channels/1',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        fetchFn: vi.fn<typeof fetch>(),
      }),
    ).rejects.toBeInstanceOf(DiscordApiError);

    const budget = new RequestBudget(1);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: '1542413934403915876', name: 'Barudak Waluh' }), {
        status: 200,
      }),
    );

    await discordFetch({
      path: '/guilds/1542413934403915876',
      botToken: 'synthetic-token',
      schema: GuildSchema,
      budget,
      fetchFn: fetchMock,
    });

    await expect(
      discordFetch({
        path: '/guilds/1542413934403915876',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        budget,
        fetchFn: fetchMock,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'UNAVAILABLE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('redacts bot tokens and webhook URLs from error strings', () => {
    const raw =
      'Failed Bot secret.token.here calling https://discord.com/api/webhooks/1542413934403915891/testonly';
    const clean = redactSensitiveText(raw);
    expect(clean).not.toContain('secret.token.here');
    expect(clean).not.toContain('testonly');
    expect(clean).toContain('[REDACTED]');
  });

  it('rejects malformed Discord JSON payloads with 502 UPSTREAM_ERROR', async () => {
    const badSchemaFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ id: 123 }), { status: 200 }));

    await expect(
      discordFetch({
        path: '/guilds/1542413934403915876',
        botToken: 'synthetic-token',
        schema: GuildSchema,
        fetchFn: badSchemaFetch,
      }),
    ).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_ERROR' });
  });
});
