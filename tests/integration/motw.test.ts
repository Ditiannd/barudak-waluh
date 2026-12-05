import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { runScheduledTick } from '../../apps/api/src/scheduler/tick';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb020_motw';
const BOT_TOKEN = 'synthetic_bot_token_for_tb020_motw';
const STAFF_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '123456789012345678',
  'synthetic_motw_staff_webhook',
].join('/');

// Friday 2026-12-04 12:00 Asia/Jakarta (05:00 UTC)
const FRIDAY_NOW = Math.floor(Date.parse('2026-12-04T05:00:00Z') / 1000);
// Sunday 2026-12-06 20:00 Asia/Jakarta (13:00 UTC) -> triggers weekly_sunday_20
const SUNDAY_20_NOW = Math.floor(Date.parse('2026-12-06T13:00:00Z') / 1000);

const ROLE_IDS = {
  owner: '100000000000000701',
  staff: '100000000000000702',
  customer: '100000000000000703',
  serverBot: '100000000000000704',
  memberOfTheWeek: '100000000000000705',
};

const OWNER_ID = '200000000000004001';
const MEMBER_A_ID = '200000000000004002';
const MEMBER_B_ID = '200000000000004003';
const NEWBIE_ID = '200000000000004004';
const PREV_WINNER_ID = '200000000000004005';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000778',
    ideas: '100000000000000779',
    birthdays: '100000000000000780',
    giveaways: '100000000000000781',
  },
  modules: {
    ...hubConfig.modules,
    community: true,
  },
};

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_STAFF: STAFF_WEBHOOK,
  };
}

describe('Member of the week full cycle (TB-020 / BW-21)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces hidden tallies, blocks self-votes and <7-day voters, rotates role on Sunday 20:00, and supports Owner undo', async () => {
    let now = FRIDAY_NOW;
    const roleOps: Array<{ method: string; url: string }> = [];
    const webhookCalls: string[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.includes(`/guilds/${COMMUNITY_HUB.discord.guildId}?with_counts=true`)) {
        return new Response(
          JSON.stringify({
            id: COMMUNITY_HUB.discord.guildId,
            approximate_member_count: 10,
            approximate_presence_count: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/widget.json')) {
        return new Response(
          JSON.stringify({
            id: COMMUNITY_HUB.discord.guildId,
            name: 'BW',
            instant_invite: null,
            presence_count: 0,
            members: [],
            channels: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/members?limit=1000')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(`/roles/${ROLE_IDS.memberOfTheWeek}`)) {
        roleOps.push({ method, url });
        return new Response(null, { status: 204 });
      }
      if (url.includes('/webhooks/')) {
        webhookCalls.push(url);
        return new Response(JSON.stringify({ id: '700000000000001001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${OWNER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: OWNER_ID, username: 'owner' },
            roles: [ROLE_IDS.owner],
            joined_at: new Date((FRIDAY_NOW - 60 * 86_400) * 1000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_A_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_A_ID, username: 'memberA' },
            roles: [ROLE_IDS.customer],
            joined_at: new Date((FRIDAY_NOW - 30 * 86_400) * 1000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_B_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_B_ID, username: 'memberB' },
            roles: [ROLE_IDS.customer],
            joined_at: new Date((FRIDAY_NOW - 30 * 86_400) * 1000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${NEWBIE_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: NEWBIE_ID, username: 'newbie' },
            roles: [ROLE_IDS.customer],
            // Joined only 2 days ago (< 7 days)
            joined_at: new Date((FRIDAY_NOW - 2 * 86_400) * 1000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    // Seed previous week's winner so we verify role removal on rotation
    await testEnv.DB.prepare(
      "INSERT INTO motw_winners (week, user_id, announced_at) VALUES ('2026-11-23', ?1, ?2)",
    )
      .bind(PREV_WINNER_ID, FRIDAY_NOW - 7 * 86_400)
      .run();

    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const sessA = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessB = await createSession(testEnv.DB, {
      userId: MEMBER_B_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessNewbie = await createSession(testEnv.DB, {
      userId: NEWBIE_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 1. Self-nomination blocked (400)
    const selfNom = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/nominate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_A_ID, reason: 'Nominating myself' }),
      }),
      makeEnv(),
    );
    expect(selfNom.status).toBe(400);

    // 2. Member A nominates Member B -> voteCount MUST be null while unannounced
    const nomRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/nominate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          nomineeId: MEMBER_B_ID,
          reason: 'Selalu bantu member baru di voice!',
        }),
      }),
      makeEnv(),
    );
    expect(nomRes.status).toBe(200);
    const nomBody = (await nomRes.json()) as {
      announced: boolean;
      nominees: Array<{ nomineeId: string; voteCount: number | null }>;
    };
    expect(nomBody.announced).toBe(false);
    expect(nomBody.nominees[0]?.voteCount).toBeNull();

    // 3. Self-vote blocked (400) & <7-day member vote blocked (403)
    const selfVote = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_B_ID }),
      }),
      makeEnv(),
    );
    expect(selfVote.status).toBe(400);

    const newbieVote = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessNewbie.sessionId}`,
          'X-CSRF-Token': sessNewbie.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_B_ID }),
      }),
      makeEnv(),
    );
    expect(newbieVote.status).toBe(403);

    // 4. Member A (>= 7 days) votes for Member B -> tally remains hidden (null)
    const voteA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_B_ID }),
      }),
      makeEnv(),
    );
    expect(voteA.status).toBe(200);
    const voteABody = (await voteA.json()) as {
      nominees: Array<{ voteCount: number | null }>;
      myVote: string | null;
    };
    expect(voteABody.myVote).toBe(MEMBER_B_ID);
    expect(voteABody.nominees[0]?.voteCount).toBeNull();

    // 5. Sunday 20:00 scheduler tick announces winner, moves Discord role from previous winner -> new winner, posts webhook
    now = SUNDAY_20_NOW;
    const tick = await runScheduledTick({
      scheduledTimeMs: SUNDAY_20_NOW * 1000,
      config: COMMUNITY_HUB,
      env: makeEnv(),
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    expect(tick.jobsExecuted).toContain('weekly_sunday_20');
    expect(roleOps.some((op) => op.method === 'DELETE' && op.url.includes(PREV_WINNER_ID))).toBe(
      true,
    );
    expect(roleOps.some((op) => op.method === 'PUT' && op.url.includes(MEMBER_B_ID))).toBe(true);
    expect(webhookCalls).toHaveLength(1);

    // 6. GET /api/motw now reveals winner and vote count (1)
    const afterReveal = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/motw`), makeEnv())
    ).json()) as {
      announced: boolean;
      winner: { userId: string } | null;
      nominees: Array<{ voteCount: number | null }>;
    };
    expect(afterReveal.announced).toBe(true);
    expect(afterReveal.winner?.userId).toBe(MEMBER_B_ID);
    expect(afterReveal.nominees[0]?.voteCount).toBe(1);

    // 7. Owner undoes announcement -> removes role & clears winner (fresh owner session at SUNDAY_20_NOW)
    const freshOwner = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: SUNDAY_20_NOW,
    });
    const undoRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/motw/announce`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${freshOwner.sessionId}`,
          'X-CSRF-Token': freshOwner.csrfToken,
        },
      }),
      makeEnv(),
    );
    expect(undoRes.status).toBe(200);
    const undoBody = (await undoRes.json()) as { announced: boolean; winner: unknown };
    expect(undoBody.announced).toBe(false);
    expect(undoBody.winner).toBeNull();
  });
});
