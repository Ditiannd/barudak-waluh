import { beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { getShortLinkTotals } from '../../apps/api/src/routes/short-links';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;

describe('GET /join and GET /join/:source short links (TB-015 / BW-28)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('redirects /join and /join/:source to the configured invite URL and counts clicks per source per day', async () => {
    // 2026-12-03T17:30:00Z -> 2026-12-04 in Asia/Jakarta.
    const dayOneSeconds = Math.floor(Date.UTC(2026, 11, 3, 17, 30, 0) / 1000);
    let now = dayOneSeconds;
    const app = createApp({ nowSeconds: () => now });

    const r1 = await app.request(
      'https://barudakwaluh.example.com/join?next=https://evil.example',
      undefined,
      { ENVIRONMENT: 'local', DB: testEnv.DB },
    );
    expect(r1.status).toBe(302);
    expect(r1.headers.get('location')).toBe(hubConfig.discord.inviteUrl);
    expect(r1.headers.get('cache-control')).toBe('no-store');
    expect(r1.headers.get('x-content-type-options')).toBe('nosniff');

    const r2 = await app.request('https://barudakwaluh.example.com/join/', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(r2.status).toBe(302);
    expect(r2.headers.get('location')).toBe(hubConfig.discord.inviteUrl);

    const r3 = await app.request('https://barudakwaluh.example.com/join/IG', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(r3.status).toBe(302);
    expect(r3.headers.get('location')).toBe(hubConfig.discord.inviteUrl);

    // Next day in Asia/Jakarta.
    now = dayOneSeconds + 86_400;
    const r4 = await app.request('https://barudakwaluh.example.com/join/ig', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(r4.status).toBe(302);

    const r5 = await app.request('https://barudakwaluh.example.com/join/tiktok', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(r5.status).toBe(302);

    const rows = await testEnv.DB.prepare(
      'SELECT source, day, count FROM link_clicks ORDER BY source ASC, day ASC',
    ).all<{ source: string; day: string; count: number }>();

    expect(rows.results).toEqual([
      { source: 'direct', day: '2026-12-04', count: 2 },
      { source: 'ig', day: '2026-12-04', count: 1 },
      { source: 'ig', day: '2026-12-05', count: 1 },
      { source: 'tiktok', day: '2026-12-05', count: 1 },
    ]);

    const totals = await getShortLinkTotals(testEnv.DB);
    expect(totals).toEqual([
      { source: 'direct', total: 2 },
      { source: 'ig', total: 2 },
      { source: 'tiktok', total: 1 },
    ]);
  });

  it('rejects invalid source slugs with 400 and multi-segment paths with 404 without writing to D1', async () => {
    const app = createApp();

    const invalid = await app.request('https://barudakwaluh.example.com/join/bad!slug', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: { code: string } };
    expect(invalidBody.error.code).toBe('BAD_REQUEST');

    const nested = await app.request('https://barudakwaluh.example.com/join/a/b', undefined, {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(nested.status).toBe(404);

    const count = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM link_clicks').first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  it('still redirects visitors if the D1 click-counter write fails', async () => {
    const app = createApp();
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return {
              async run() {
                throw new Error('simulated_d1_unavailable');
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    const res = await app.request('https://barudakwaluh.example.com/join/twitter', undefined, {
      ENVIRONMENT: 'local',
      DB: brokenDb,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(hubConfig.discord.inviteUrl);
  });
});
