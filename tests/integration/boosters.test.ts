import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb026_boosters';
const BOT_TOKEN = 'synthetic_bot_token_for_tb026_boosters';
const NOW = 1_765_900_000;

const ROLE_IDS = {
  owner: '100000000000000801',
  staff: '100000000000000802',
  customer: '100000000000000803',
  serverBot: '100000000000000804',
  memberOfTheWeek: '100000000000000805',
};

const BOOSTER_OPTED_IN = '200000000000009001';
const BOOSTER_PRIVATE = '200000000000009002';
const BOOSTER_BOT = '200000000000009003';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: { ...hubConfig.discord, roleIds: ROLE_IDS },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000878',
    ideas: '100000000000000879',
    birthdays: '100000000000000880',
    giveaways: '100000000000000881',
  },
  boosters: {
    perks: [
      { id: 'Role warna khusus booster', en: 'Exclusive booster role colour' },
      { id: 'Emoji tambahan', en: 'Extra emoji slots' },
    ],
  },
  modules: { ...hubConfig.modules, community: true },
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('GET /api/boosters booster wall and perks (TB-026 / BW-30)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 when the community module is disabled', async () => {
    const app = createApp({
      hubConfig: { ...COMMUNITY_HUB, modules: { ...COMMUNITY_HUB.modules, community: false } },
      nowSeconds: () => NOW,
    });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/boosters`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
    });
    expect(res.status).toBe(404);
  });

  it('fails closed with 503 when the bot token is missing', async () => {
    const app = createApp({ hubConfig: COMMUNITY_HUB, nowSeconds: () => NOW });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/boosters`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(res.status).toBe(503);
  });

  it('shows only consenting human boosters, caches for 10 minutes, and drops a member the moment they revoke', async () => {
    let memberListCalls = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/members?limit=1000')) {
        memberListCalls += 1;
        return jsonResponse([
          {
            user: { id: BOOSTER_OPTED_IN, username: 'ayu', global_name: 'Ayu', avatar: null },
            premium_since: '2026-10-01T10:00:00.000Z',
          },
          {
            user: { id: BOOSTER_PRIVATE, username: 'rahasia' },
            premium_since: '2026-09-01T10:00:00.000Z',
          },
          {
            user: { id: BOOSTER_BOT, username: 'boostbot', bot: true },
            premium_since: '2026-08-01T10:00:00.000Z',
          },
        ]);
      }
      if (url.includes('/invites/')) {
        return jsonResponse({
          code: 'HnkvEJ7T9c',
          approximate_member_count: 120,
          approximate_presence_count: 35,
          guild: {
            id: COMMUNITY_HUB.discord.guildId,
            name: 'Synthetic',
            premium_subscription_count: 7,
          },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => NOW,
    });

    for (const userId of [BOOSTER_OPTED_IN, BOOSTER_BOT]) {
      await testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'booster_wall', ?2)",
      )
        .bind(userId, NOW)
        .run();
    }

    const first = await app.fetch(new Request(`${SITE_ORIGIN}/api/boosters`), workerEnv);
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('public, s-maxage=600');
    const body = (await first.json()) as {
      boostCount: number | null;
      perks: Array<{ id: string; en: string }>;
      boosters: Array<{ userId: string; displayName: string }>;
    };
    expect(body.boostCount).toBe(7);
    expect(body.perks).toHaveLength(2);
    expect(body.boosters).toEqual([
      expect.objectContaining({ userId: BOOSTER_OPTED_IN, displayName: 'Ayu' }),
    ]);

    // Second read inside the 10 minute window never calls the Discord member list again.
    await app.fetch(new Request(`${SITE_ORIGIN}/api/boosters`), workerEnv);
    expect(memberListCalls).toBe(1);

    // Revoking the consent invalidates the cache immediately, so the next read refetches.
    const sess = await createSession(testEnv.DB, {
      userId: BOOSTER_OPTED_IN,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: NOW,
    });
    const revoke = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/consent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          Cookie: `__Host-session=${sess.sessionId}`,
          'X-CSRF-Token': sess.csrfToken,
        },
        body: JSON.stringify({ scope: 'booster_wall', granted: false }),
      }),
      workerEnv,
    );
    expect(revoke.status).toBe(200);

    const afterRevoke = await app.fetch(new Request(`${SITE_ORIGIN}/api/boosters`), workerEnv);
    const afterBody = (await afterRevoke.json()) as { boosters: unknown[] };
    expect(afterBody.boosters).toHaveLength(0);
    expect(memberListCalls).toBe(2);
  });
});
