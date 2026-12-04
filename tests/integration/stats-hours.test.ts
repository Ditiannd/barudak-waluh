import { beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
// 2026-12-04T04:00:00Z
const BASE_NOW = 1_796_356_800;

describe('GET /api/stats/hours Best time to join route (TB-017 / BW-23)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns ready=false with Cache-Control s-maxage=600 when fewer than 7 days exist', async () => {
    await testEnv.DB.prepare(
      "INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES ('2026-12-03', 20, 15, 4)",
    ).run();

    const app = createApp({ nowSeconds: () => BASE_NOW });
    const res = await app.request('https://barudakwaluh.netlify.app/api/stats/hours', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, s-maxage=600');
    const body = (await res.json()) as {
      ready: boolean;
      daysCollected: number;
      hours: unknown[];
      busiestWindow: unknown;
    };
    expect(body.ready).toBe(false);
    expect(body.daysCollected).toBe(1);
    expect(body.hours).toEqual([]);
    expect(body.busiestWindow).toBeNull();
  });

  it('returns ready=true with 24 hours and busiest 3-hour window once 7 recent days exist, and caches 600s', async () => {
    const days = [
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ];
    const stmts = [
      // Stale row older than 28 days should be excluded from the 4-week window.
      testEnv.DB.prepare(
        "INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES ('2026-10-01', 3, 999, 100)",
      ),
    ];
    for (const day of days) {
      stmts.push(
        testEnv.DB.prepare(
          'INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES (?1, ?2, ?3, ?4)',
        ).bind(day, 20, 22, 6),
        testEnv.DB.prepare(
          'INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES (?1, ?2, ?3, ?4)',
        ).bind(day, 21, 26, 8),
        testEnv.DB.prepare(
          'INSERT INTO hourly_stats (day, hour, people_online, voice_people) VALUES (?1, ?2, ?3, ?4)',
        ).bind(day, 22, 24, 7),
      );
    }
    await testEnv.DB.batch(stmts);

    let now = BASE_NOW;
    const app = createApp({ nowSeconds: () => now });

    const first = await app.request('https://barudakwaluh.netlify.app/api/stats/hours', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(first.status).toBe(200);
    const body1 = (await first.json()) as {
      ready: boolean;
      daysCollected: number;
      hours: Array<{ hour: number; avgOnline: number; isPeak: boolean }>;
      busiestWindow: { startHour: number; endHour: number; avgOnline: number } | null;
    };
    expect(body1.ready).toBe(true);
    expect(body1.daysCollected).toBe(7);
    expect(body1.hours).toHaveLength(24);
    expect(body1.busiestWindow).toEqual({ startHour: 20, endHour: 23, avgOnline: 24 });
    // Excluded 2026-10-01 row must not inflate hour 3.
    expect(body1.hours[3]?.avgOnline).toBe(0);

    // Clear hourly_stats and request again within 600s -> served from D1 cache.
    await testEnv.DB.prepare('DELETE FROM hourly_stats').run();
    now += 120;
    const second = await app.request(
      'https://barudakwaluh.netlify.app/api/stats/hours',
      undefined,
      {
        ENVIRONMENT: 'local',
        DB: testEnv.DB,
      },
    );
    expect(second.status).toBe(200);
    const body2 = (await second.json()) as { ready: boolean; daysCollected: number };
    expect(body2.ready).toBe(true);
    expect(body2.daysCollected).toBe(7);
  });
});
