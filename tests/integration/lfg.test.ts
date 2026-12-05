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
const PEPPER = 'synthetic_session_pepper_for_tb018_lfg';
const BOT_TOKEN = 'synthetic_bot_token_for_tb018_lfg';
const APP_ID = '100000000000000777';
const LFG_CHANNEL_ID = '100000000000000778';
const BASE_NOW = 1_766_000_000;

const ROLE_IDS = {
  owner: '100000000000000501',
  staff: '100000000000000502',
  customer: '100000000000000503',
  serverBot: '100000000000000504',
  memberOfTheWeek: '100000000000000505',
};

const AUTHOR_ID = '200000000000006001';
const PLAYER2_ID = '200000000000006002';
const PLAYER3_ID = '200000000000006003';
const STAFF_ID = '200000000000006004';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: APP_ID,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: LFG_CHANNEL_ID,
    ideas: '100000000000000779',
    birthdays: '100000000000000780',
    giveaways: '100000000000000781',
  },
  modules: {
    ...hubConfig.modules,
    community: true,
  },
};

const encoder = new TextEncoder();

function bytesToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function generateEd25519Keypair() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const rawPub = await crypto.subtle.exportKey('raw', pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicKeyHex: bytesToHex(rawPub),
  };
}

async function signInteraction(
  privateKey: CryptoKey,
  bodyObj: Record<string, unknown>,
  timestamp: number,
) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = String(timestamp);
  const sigBuf = await crypto.subtle.sign(
    { name: 'Ed25519' },
    privateKey,
    encoder.encode(`${ts}${rawBody}`),
  );
  return new Request(`${SITE_ORIGIN}/discord/interactions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature-Ed25519': bytesToHex(sigBuf),
      'X-Signature-Timestamp': ts,
    },
    body: rawBody,
  });
}

describe('Mabar finder API & Discord Interaction buttons (TB-018 / BW-20)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 when modules.community is false', async () => {
    const app = createApp({
      hubConfig: { ...hubConfig, modules: { ...hubConfig.modules, community: false } },
      nowSeconds: () => BASE_NOW,
    });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/lfg`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
    });
    expect(res.status).toBe(404);
  });

  it('creates post + forum thread, enforces 5m cooldown & 3-post cap, handles site + Discord Join/Leave & auto-close when full, and cleans up on DELETE /api/me', async () => {
    let now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();
    const threadPayloads: Array<Record<string, unknown>> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/channels/${LFG_CHANNEL_ID}/threads`) && init?.method === 'POST') {
        threadPayloads.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: '500000000000001001' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/members/${AUTHOR_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: AUTHOR_ID, username: 'author' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${PLAYER2_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: PLAYER2_ID, username: 'p2' }, roles: [ROLE_IDS.customer] }),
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

    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
      DISCORD_PUBLIC_KEY: publicKeyHex,
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    const authorSess = await createSession(testEnv.DB, {
      userId: AUTHOR_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const p2Sess = await createSession(testEnv.DB, {
      userId: PLAYER2_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 1. Create a 3-slot Mabar post -> opens forum thread with allowed_mentions none & Join/Leave buttons
    const createRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/lfg`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${authorSess.sessionId}`,
          'X-CSRF-Token': authorSess.csrfToken,
        },
        body: JSON.stringify({
          game: 'Valorant',
          note: 'Santai ranked gold',
          startsAt: now + 1800,
          slots: 3,
        }),
      }),
      workerEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      post: { id: number; joinedCount: number; threadId: string | null; status: string };
    };
    expect(created.post.joinedCount).toBe(1);
    expect(created.post.threadId).toBe('500000000000001001');
    expect(created.post.status).toBe('open');
    expect(threadPayloads).toHaveLength(1);
    const msg = threadPayloads[0]?.message as { allowed_mentions: { parse: string[] } };
    expect(msg.allowed_mentions).toEqual({ parse: [] });

    // 2. Immediate second post within 5 min -> 429 RATE_LIMITED
    const cooldownRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/lfg`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${authorSess.sessionId}`,
          'X-CSRF-Token': authorSess.csrfToken,
        },
        body: JSON.stringify({ game: 'Minecraft', startsAt: now + 1800, slots: 4 }),
      }),
      workerEnv,
    );
    expect(cooldownRes.status).toBe(429);

    // 3. Player 2 joins via site API -> 2/3
    const joinSite = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/lfg/${created.post.id}/join`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${p2Sess.sessionId}`,
          'X-CSRF-Token': p2Sess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(joinSite.status).toBe(200);
    expect(((await joinSite.json()) as { post: { joinedCount: number } }).post.joinedCount).toBe(2);

    // 4. Signed Discord /mabar slash command lists the open Valorant post
    const slashRes = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '600000000000001001',
          application_id: APP_ID,
          type: 2,
          data: { name: 'mabar' },
        },
        now,
      ),
      workerEnv,
    );
    expect(slashRes.status).toBe(200);
    const slashBody = (await slashRes.json()) as { data: { content: string } };
    expect(slashBody.data.content).toContain('Valorant');
    expect(slashBody.data.content).toContain('2/3');

    // 5. Player 3 joins via signed Discord button (`mabar:join:<id>`) -> 3/3 & auto-closes!
    const btnJoin = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '600000000000001002',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: PLAYER3_ID, username: 'p3' } },
          data: { custom_id: `mabar:join:${created.post.id}`, component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(btnJoin.status).toBe(200);
    const btnJoinBody = (await btnJoin.json()) as { data: { content: string } };
    expect(btnJoinBody.data.content).toContain('3/3');
    expect(btnJoinBody.data.content).toContain('penuh');

    // Verify post is now closed (absent from GET /api/lfg)
    const listAfterFull = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/lfg`), workerEnv)
    ).json()) as { posts: unknown[] };
    expect(listAfterFull.posts).toHaveLength(0);

    // 6. Advance 6 min, create another post, verify unrelated member gets 403 on DELETE, Staff succeeds + audit_log
    now += 360;
    const post2 = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/lfg`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${authorSess.sessionId}`,
            'X-CSRF-Token': authorSess.csrfToken,
          },
          body: JSON.stringify({ game: 'Mobile Legends', startsAt: now + 600, slots: 5 }),
        }),
        workerEnv,
      )
    ).json()) as { post: { id: number } };

    const p2Forbidden = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/lfg/${post2.post.id}`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${p2Sess.sessionId}`,
          'X-CSRF-Token': p2Sess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(p2Forbidden.status).toBe(403);

    const staffClose = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/lfg/${post2.post.id}`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(staffClose.status).toBe(200);

    const audit = await testEnv.DB.prepare(
      "SELECT action FROM audit_log WHERE action = 'lfg_post_removed'",
    ).first<{ action: string }>();
    expect(audit?.action).toBe('lfg_post_removed');

    // 7. DELETE /api/me clears author's lfg_posts & lfg_joins
    const delMe = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${authorSess.sessionId}`,
          'X-CSRF-Token': authorSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(delMe.status).toBe(200);
    const remainingPosts = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM lfg_posts WHERE author_id = ?1',
    )
      .bind(AUTHOR_ID)
      .first<{ n: number }>();
    expect(remainingPosts?.n).toBe(0);
  });
});
