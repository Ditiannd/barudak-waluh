import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

const SYNTHETIC_WIDGET_PEAK_1 = {
  id: hubConfig.discord.guildId,
  name: 'Barudak Waluh',
  presence_count: 5,
  channels: [{ id: '100000000000000101', name: 'Voice WALUH', position: 0 }],
  members: [
    {
      id: '100000000000000201',
      username: 'Nadia',
      status: 'online',
      channel_id: '100000000000000101',
    },
    { id: '100000000000000202', username: 'Bima', status: 'online' },
    // Hidden bots must be excluded from people_online and voice_people everywhere.
    {
      id: '100000000000000203',
      username: 'Arcane',
      status: 'online',
      channel_id: '100000000000000101',
    },
    { id: '100000000000000204', username: 'ProBot', status: 'online' },
  ],
};

const SYNTHETIC_WIDGET_PEAK_2 = {
  ...SYNTHETIC_WIDGET_PEAK_1,
  members: [
    ...SYNTHETIC_WIDGET_PEAK_1.members,
    {
      id: '100000000000000205',
      username: 'Raka',
      status: 'online',
      channel_id: '100000000000000101',
    },
  ],
};

describe('Scheduler tick and hourly_stats snapshot job (TB-016)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('skips snapshot on :05 ticks and records bot-filtered hourly peaks on :15 and :30 ticks', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SYNTHETIC_WIDGET_PEAK_1), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SYNTHETIC_WIDGET_PEAK_2), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    // 2026-12-04 14:05 WIB -> no Discord call.
    const t05 = await runScheduledTick({
      scheduledTimeMs: Date.UTC(2026, 11, 4, 7, 5, 0),
      config: hubConfig,
      env: { ENVIRONMENT: 'local' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(t05.jobsExecuted).toEqual(['five_minute_checks']);
    expect(t05.snapshot).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(0);

    // 2026-12-04 14:15 WIB -> 2 humans online, 1 human in voice (Arcane & ProBot excluded).
    const t15 = await runScheduledTick({
      scheduledTimeMs: Date.UTC(2026, 11, 4, 7, 15, 0),
      config: hubConfig,
      env: { ENVIRONMENT: 'local' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(t15.snapshot).toEqual({
      day: '2026-12-04',
      hour: 14,
      peopleOnline: 2,
      voicePeople: 1,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // 2026-12-04 14:30 WIB -> 3 humans online, 2 humans in voice -> updates same (day, hour) peak.
    const t30 = await runScheduledTick({
      scheduledTimeMs: Date.UTC(2026, 11, 4, 7, 30, 0),
      config: hubConfig,
      env: { ENVIRONMENT: 'local' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(t30.snapshot).toEqual({
      day: '2026-12-04',
      hour: 14,
      peopleOnline: 3,
      voicePeople: 2,
    });

    const row = await testEnv.DB.prepare(
      'SELECT day, hour, people_online, voice_people FROM hourly_stats WHERE day = ?1 AND hour = ?2',
    )
      .bind('2026-12-04', 14)
      .first<{ day: string; hour: number; people_online: number; voice_people: number }>();
    expect(row).toEqual({
      day: '2026-12-04',
      hour: 14,
      people_online: 3,
      voice_people: 2,
    });
  });

  it('purges hourly_stats older than 56 days on the daily midnight WIB slot', async () => {
    await testEnv.DB.prepare(
      'INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES (?1, ?2, ?3, ?4)',
    )
      .bind('2026-09-01', 12, 4, 1)
      .run();
    await testEnv.DB.prepare(
      'INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES (?1, ?2, ?3, ?4)',
    )
      .bind('2026-12-01', 12, 6, 2)
      .run();

    const mockFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(SYNTHETIC_WIDGET_PEAK_1), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    // 2026-12-03T17:00:00Z = 2026-12-04 00:00 WIB (daily midnight).
    const report = await runScheduledTick({
      scheduledTimeMs: Date.UTC(2026, 11, 3, 17, 0, 0),
      config: hubConfig,
      env: { ENVIRONMENT: 'local' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(report.jobsExecuted).toContain('daily_midnight');
    expect(report.purgedHourlyStats).toBe(1);

    const remaining = await testEnv.DB.prepare(
      'SELECT day FROM hourly_stats ORDER BY day ASC',
    ).all<{ day: string }>();
    expect(remaining.results.map((r) => r.day)).toEqual(['2026-12-01', '2026-12-04']);
  });

  it('records a job_failed security_event when the upstream widget fetch fails', async () => {
    const failingFetch = vi.fn<typeof fetch>(
      async () => new Response('upstream error', { status: 502 }),
    );

    await expect(
      runScheduledTick({
        scheduledTimeMs: Date.UTC(2026, 11, 4, 7, 15, 0),
        config: hubConfig,
        env: { ENVIRONMENT: 'local' },
        db: testEnv.DB,
        appVersion: '0.1.0',
        fetchFn: failingFetch,
        sleepFn: async () => {},
      }),
    ).rejects.toThrow();

    const event = await testEnv.DB.prepare(
      "SELECT kind, detail FROM security_events WHERE kind = 'job_failed'",
    ).first<{ kind: string; detail: string }>();
    expect(event?.kind).toBe('job_failed');
    expect(event?.detail).toContain('hourly_stats_snapshot');
  });

  it('uses Bot-authenticated GET /guilds/:id?with_counts=true when DISCORD_BOT_TOKEN is configured', async () => {
    const requestedUrls: string[] = [];
    const authHeaders: Array<string | null> = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      authHeaders.push(new Headers(init?.headers).get('Authorization'));
      if (url.includes('/members')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(`/guilds/${hubConfig.discord.guildId}?with_counts=true`)) {
        return new Response(
          JSON.stringify({
            id: hubConfig.discord.guildId,
            approximate_member_count: 50,
            approximate_presence_count: 20,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ global: true, retry_after: 60 }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'X-RateLimit-Global': 'true' },
      });
    });

    const report = await runScheduledTick({
      scheduledTimeMs: Date.UTC(2026, 11, 4, 7, 15, 0),
      config: hubConfig,
      env: { ENVIRONMENT: 'local', DISCORD_BOT_TOKEN: 'synthetic_bot_token_for_stats' },
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });

    const expectedHumans = Math.max(0, 20 - hubConfig.discord.botCount);
    expect(report.snapshot).toEqual({
      day: '2026-12-04',
      hour: 14,
      peopleOnline: expectedHumans,
      voicePeople: 0,
    });
    expect(requestedUrls.some((u) => u.includes('/widget.json'))).toBe(false);
    expect(
      requestedUrls.some((u) =>
        u.includes(`/guilds/${hubConfig.discord.guildId}?with_counts=true`),
      ),
    ).toBe(true);
    expect(authHeaders.every((h) => h === 'Bot synthetic_bot_token_for_stats')).toBe(true);
  });
});
