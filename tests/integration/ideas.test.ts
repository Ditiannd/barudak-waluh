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
const PEPPER = 'synthetic_session_pepper_for_tb019_ideas';
const BOT_TOKEN = 'synthetic_bot_token_for_tb019_ideas';
const IDEAS_CHANNEL_ID = '100000000000000779';
const BASE_NOW = 1_766_100_000;

const ROLE_IDS = {
  owner: '100000000000000601',
  staff: '100000000000000602',
  customer: '100000000000000603',
  serverBot: '100000000000000604',
  memberOfTheWeek: '100000000000000605',
};

const MEMBER_A_ID = '200000000000005001';
const MEMBER_B_ID = '200000000000005002';
const STAFF_ID = '200000000000005003';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000778',
    ideas: IDEAS_CHANNEL_ID,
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
  };
}

describe('Suggestion board with voting & duplicate merge (TB-019 / BW-22)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 when modules.community is false', async () => {
    const app = createApp({
      hubConfig: { ...hubConfig, modules: { ...hubConfig.modules, community: false } },
      nowSeconds: () => BASE_NOW,
    });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/ideas`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(res.status).toBe(404);
  });

  it('submits suggestions to forum threads, toggles 1 vote per member, enforces staff status updates & duplicate merge, and clears on DELETE /api/me', async () => {
    const now = BASE_NOW;
    let threadCounter = 1;
    const threadMessages: Array<{ url: string; content: string; allowed_mentions: unknown }> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/channels/${IDEAS_CHANNEL_ID}/threads`) && init?.method === 'POST') {
        const id = `50000000000000200${threadCounter++}`;
        return new Response(JSON.stringify({ id }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/channels/50000000000000200') && url.endsWith('/messages')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          content: string;
          allowed_mentions: unknown;
        };
        threadMessages.push({
          url,
          content: parsed.content,
          allowed_mentions: parsed.allowed_mentions,
        });
        return new Response(JSON.stringify({ id: '600000000000002001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${MEMBER_A_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_A_ID, username: 'memberA' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_B_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_B_ID, username: 'memberB' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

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
    const sessStaff = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 1. Member A submits Idea #1 -> mirrored to forum thread with 1 initial vote
    const create1 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/ideas`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          title: 'Turnamen Valorant bulanan',
          body: 'Adakan turnamen santai antar member setiap akhir bulan.',
        }),
      }),
      makeEnv(),
    );
    expect(create1.status).toBe(201);
    const idea1 = (
      (await create1.json()) as {
        idea: { id: number; voteCount: number; threadId: string | null };
      }
    ).idea;
    expect(idea1.voteCount).toBe(1);
    expect(idea1.threadId).toBe('500000000000002001');

    // 2. Member B submits duplicate Idea #2
    const create2 = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/ideas`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({
          title: 'Lomba Valorant rutin',
          body: 'Usul bikin turnamen bulanan biar makin ramai dan seru.',
        }),
      }),
      makeEnv(),
    );
    expect(create2.status).toBe(201);
    const idea2 = ((await create2.json()) as { idea: { id: number } }).idea;

    // 3. Member B votes on Idea #1 (count -> 2), then toggles off (count -> 1)
    const voteOn = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/ideas/${idea1.id}/vote`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      }),
      makeEnv(),
    );
    expect(voteOn.status).toBe(200);
    expect(((await voteOn.json()) as { idea: { voteCount: number } }).idea.voteCount).toBe(2);

    const voteOff = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/ideas/${idea1.id}/vote`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      }),
      makeEnv(),
    );
    expect(((await voteOff.json()) as { idea: { voteCount: number } }).idea.voteCount).toBe(1);

    // 4. Member A gets 403 on PATCH /api/staff/ideas/:id
    const memberDenied = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/ideas/${idea1.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ status: 'planned' }),
      }),
      makeEnv(),
    );
    expect(memberDenied.status).toBe(403);

    // 5. Staff sets Idea #1 -> planned AND merges Idea #2 into Idea #1 (transfers Member B's vote -> Idea #1 has 2 votes!)
    const staffPlan = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/ideas/${idea1.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessStaff.sessionId}`,
          'X-CSRF-Token': sessStaff.csrfToken,
        },
        body: JSON.stringify({ status: 'planned' }),
      }),
      makeEnv(),
    );
    expect(staffPlan.status).toBe(200);

    const staffMerge = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/ideas/${idea2.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessStaff.sessionId}`,
          'X-CSRF-Token': sessStaff.csrfToken,
        },
        body: JSON.stringify({ mergeIntoId: idea1.id }),
      }),
      makeEnv(),
    );
    expect(staffMerge.status).toBe(200);
    const mergedBody = (await staffMerge.json()) as {
      idea: { status: string; mergedIntoId: number | null };
    };
    expect(mergedBody.idea.status).toBe('declined');
    expect(mergedBody.idea.mergedIntoId).toBe(idea1.id);

    // Both Discord threads received status updates with allowed_mentions: { parse: [] }
    expect(threadMessages).toHaveLength(2);
    expect(threadMessages[0]?.content).toContain('planned');
    expect(threadMessages[0]?.allowed_mentions).toEqual({ parse: [] });
    expect(threadMessages[1]?.content).toContain(`#${idea1.id}`);

    // Idea #1 now has 2 votes (Member A + merged Member B)
    const listRes = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/ideas?status=planned`), makeEnv())
    ).json()) as { ideas: Array<{ id: number; voteCount: number }> };
    expect(listRes.ideas).toHaveLength(1);
    expect(listRes.ideas[0]?.voteCount).toBe(2);

    // 6. DELETE /api/me removes Member A's ideas & votes
    const delA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
      }),
      makeEnv(),
    );
    expect(delA.status).toBe(200);
    const leftA = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM ideas WHERE author_id = ?1')
      .bind(MEMBER_A_ID)
      .first<{ n: number }>();
    expect(leftA?.n).toBe(0);
  });
});
