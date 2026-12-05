import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { writeBooleanFlag } from '../../apps/api/src/lib/kill-switch';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_sr4_review';
const BOT_TOKEN = 'synthetic_bot_token_for_sr4_review';
const APP_ID = '100000000000000888';
// Friday 2026-12-04 12:00 Asia/Jakarta (05:00 UTC) so MOTW voting is open
const BASE_NOW = Math.floor(Date.parse('2026-12-04T05:00:00Z') / 1000);

const ROLE_IDS = {
  owner: '100000000000000901',
  staff: '100000000000000902',
  customer: '100000000000000903',
  serverBot: '100000000000000904',
  memberOfTheWeek: '100000000000000905',
};

const OWNER_ID = '200000000000006001';
const STAFF_ID = '200000000000006002';
const MEMBER_A_ID = '200000000000006003';
const MEMBER_B_ID = '200000000000006004';
const EX_MEMBER_ID = '200000000000006005';
const BOT_ACTOR_ID = '200000000000006006';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: APP_ID,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000978',
    ideas: '100000000000000979',
    birthdays: '100000000000000980',
    giveaways: '100000000000000981',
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
  return { privateKey: pair.privateKey, publicKeyHex: bytesToHex(rawPub) };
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

describe('Release 4 Security Review regressions (T-089 / SR4-01..SR4-06)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('SR4-01 & SR4-03: enforces read_only_mode on Discord button mutations, rejects cross-guild/guildless components, and blocks bot actors on Mabar buttons', async () => {
    const now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_PUBLIC_KEY: publicKeyHex,
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // Seed an open Mabar post and an open giveaway directly in D1
    await testEnv.DB.prepare(
      `INSERT INTO lfg_posts (id, author_id, game, note, starts_at, slots, status, created_at)
       VALUES (10, ?1, 'Valorant', NULL, ?2, 4, 'open', ?3)`,
    )
      .bind(MEMBER_A_ID, now + 1800, now)
      .run();
    await testEnv.DB.prepare(
      `INSERT INTO giveaways (id, kind, title, winners, ends_at, status, created_by, created_at)
       VALUES (20, 'giveaway', 'Nitro SR4', 1, ?1, 'open', ?2, ?3)`,
    )
      .bind(now + 3600, STAFF_ID, now)
      .run();

    // SR4-03a: Cross-guild interaction is rejected with 401 + signature_failure
    const wrongGuildRes = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '900000000000001001',
          application_id: APP_ID,
          guild_id: '999999999999999999',
          type: 3,
          member: { user: { id: MEMBER_B_ID, username: 'memberB' } },
          data: { custom_id: 'mabar:join:10', component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(wrongGuildRes.status).toBe(401);

    // SR4-03b: Guildless MESSAGE_COMPONENT is rejected with 401
    const noGuildBtnRes = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '900000000000001002',
          application_id: APP_ID,
          type: 3,
          user: { id: MEMBER_B_ID, username: 'memberB' },
          data: { custom_id: 'mabar:join:10', component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(noGuildBtnRes.status).toBe(401);

    // SR4-03c: Bot actor clicking mabar:join in the right guild is rejected and cannot join
    const botJoinRes = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '900000000000001003',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: BOT_ACTOR_ID, username: 'botuser', bot: true } },
          data: { custom_id: 'mabar:join:10', component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(botJoinRes.status).toBe(200);
    const botJoinBody = (await botJoinRes.json()) as { data: { content: string } };
    expect(botJoinBody.data.content.toLowerCase()).toContain('bot');

    // SR4-01: Enable global read_only_mode
    await writeBooleanFlag(testEnv.DB, 'read_only_mode', true, OWNER_ID, now);

    // PING still returns PONG so Discord never disables the endpoint
    const pingRes = await app.fetch(
      await signInteraction(
        privateKey,
        { id: '900000000000001004', application_id: APP_ID, type: 1 },
        now,
      ),
      workerEnv,
    );
    expect(pingRes.status).toBe(200);
    expect(await pingRes.json()).toEqual({ type: 1 });

    // Mutating Mabar & Giveaway buttons return calm read-only message and write 0 D1 rows
    const roMabar = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '900000000000001005',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: MEMBER_B_ID, username: 'memberB' } },
          data: { custom_id: 'mabar:join:10', component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(roMabar.status).toBe(200);
    expect(((await roMabar.json()) as { data: { content: string } }).data.content).toContain(
      'baca-saja',
    );

    const roGiveaway = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '900000000000001006',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: MEMBER_B_ID, username: 'memberB' } },
          data: { custom_id: 'giveaway:enter:20', component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(roGiveaway.status).toBe(200);
    expect(((await roGiveaway.json()) as { data: { content: string } }).data.content).toContain(
      'baca-saja',
    );

    const joinsCount = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM lfg_joins').first<{
      n: number;
    }>();
    const entriesCount = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM giveaway_entries',
    ).first<{ n: number }>();
    expect(Number(joinsCount?.n ?? 0)).toBe(0);
    expect(Number(entriesCount?.n ?? 0)).toBe(0);
  });

  it('SR4-02: GET /api/me/export includes strictly user-scoped lfgPosts, ideas, and giveawayEntries', async () => {
    const now = BASE_NOW;
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // Seed records for Member A and Member B
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `INSERT INTO lfg_posts (id, author_id, game, note, starts_at, slots, status, created_at)
           VALUES (1, ?1, 'Valorant', 'Rank santai', ?2, 5, 'open', ?3)`,
      ).bind(MEMBER_A_ID, now + 1800, now),
      testEnv.DB.prepare(
        `INSERT INTO lfg_posts (id, author_id, game, note, starts_at, slots, status, created_at)
           VALUES (2, ?1, 'Dota 2', 'Rahasia B', ?2, 5, 'open', ?3)`,
      ).bind(MEMBER_B_ID, now + 1800, now),
      testEnv.DB.prepare(
        `INSERT INTO ideas (id, author_id, title, body, status, created_at)
           VALUES (1, ?1, 'Channel film', 'Buat nonton bareng tiap akhir pekan.', 'new', ?2)`,
      ).bind(MEMBER_A_ID, now),
      testEnv.DB.prepare(
        `INSERT INTO ideas (id, author_id, title, body, status, created_at)
           VALUES (2, ?1, 'Saran B', 'Saran milik member lain.', 'new', ?2)`,
      ).bind(MEMBER_B_ID, now),
      testEnv.DB.prepare(
        `INSERT INTO giveaways (id, kind, title, winners, ends_at, status, created_by, created_at)
           VALUES (5, 'poll', 'Mabar Jumat', NULL, ?1, 'open', ?2, ?3)`,
      ).bind(now + 3600, STAFF_ID, now),
      testEnv.DB.prepare(
        "INSERT INTO giveaway_entries (giveaway_id, user_id, choice) VALUES (5, ?1, 'Valorant')",
      ).bind(MEMBER_A_ID),
      testEnv.DB.prepare(
        "INSERT INTO giveaway_entries (giveaway_id, user_id, choice) VALUES (5, ?1, 'Minecraft')",
      ).bind(MEMBER_B_ID),
    ]);

    const sessA = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${sessA.sessionId}` },
      }),
      workerEnv,
    );
    expect(exportRes.status).toBe(200);
    const data = (await exportRes.json()) as {
      lfgPosts: Array<{ id: number; game: string }>;
      ideas: Array<{ id: number; title: string }>;
      giveawayEntries: Array<{ giveawayId: number; choice: string | null }>;
    };
    expect(data.lfgPosts).toHaveLength(1);
    expect(data.lfgPosts[0]?.game).toBe('Valorant');
    expect(data.ideas).toHaveLength(1);
    expect(data.ideas[0]?.title).toBe('Channel film');
    expect(data.giveawayEntries).toEqual([{ giveawayId: 5, choice: 'Valorant' }]);
  });

  it('SR4-04: POST /api/motw/vote fails closed on 404 non-member and bot voter accounts', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${EX_MEMBER_ID}`)) {
        // First call from requireAuthorizedUser succeeds if cached; test direct non-member 404
        return new Response('not found', { status: 404 });
      }
      if (url.endsWith(`/members/${BOT_ACTOR_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: BOT_ACTOR_ID, username: 'botvoter', bot: true },
            roles: [ROLE_IDS.customer],
            joined_at: new Date((now - 60 * 86_400) * 1000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    // Pre-cache auth member snapshot for EX_MEMBER_ID (simulating a user who left the guild < 60 s ago)
    // so requireAuthorizedUser passes and checkVoterMembershipAge hits live Discord 404.
    await testEnv.DB.prepare(
      `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
       VALUES (?1, ?2, ?3, 60)`,
    )
      .bind(
        `auth:member:${COMMUNITY_HUB.discord.guildId}:${EX_MEMBER_ID}`,
        JSON.stringify({
          id: EX_MEMBER_ID,
          username: 'exmember',
          displayName: 'exmember',
          avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
          role: 'member',
          roles: [ROLE_IDS.customer],
          isMember: true,
          joinedAt: new Date((now - 30 * 86_400) * 1000).toISOString(),
          boostingSince: null,
        }),
        now,
      )
      .run();

    // Seed a valid nomination for MEMBER_A_ID in the current week
    await testEnv.DB.prepare(
      `INSERT INTO motw_nominations (week, nominee_id, nominator_id, reason, created_at)
       VALUES ('2026-11-30', ?1, ?2, 'Sangat aktif membantu member baru', ?3)`,
    )
      .bind(MEMBER_A_ID, MEMBER_B_ID, now)
      .run();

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
      nowSeconds: () => now,
    });

    const exSess = await createSession(testEnv.DB, {
      userId: EX_MEMBER_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const exVote = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${exSess.sessionId}`,
          'X-CSRF-Token': exSess.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_A_ID }),
      }),
      workerEnv,
    );
    expect(exVote.status).toBe(403);

    const botSess = await createSession(testEnv.DB, {
      userId: BOT_ACTOR_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const botVote = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/motw/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${botSess.sessionId}`,
          'X-CSRF-Token': botSess.csrfToken,
        },
        body: JSON.stringify({ nomineeId: MEMBER_A_ID }),
      }),
      workerEnv,
    );
    expect(botVote.status).toBe(403);
  });

  it('SR4-05 & SR4-06: rejects duplicate/empty poll options after sanitization and rate-limits giveaway reroll with telemetry', async () => {
    const now = BASE_NOW;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${OWNER_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: OWNER_ID, username: 'owner' }, roles: [ROLE_IDS.owner] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/messages')) {
        return new Response(JSON.stringify({ id: '900000000000009001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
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
      nowSeconds: () => now,
    });

    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // SR4-06: Duplicate sanitized poll options -> 400
    const dupPoll = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/giveaways`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          kind: 'poll',
          title: 'Pilih game',
          durationSeconds: 3600,
          options: ['Valorant', '  Valorant  '],
        }),
      }),
      workerEnv,
    );
    expect(dupPoll.status).toBe(400);

    // SR4-05: 11th owner reroll within 60 s triggers 429 + rate_limit_hit security_event
    await testEnv.DB.prepare(
      `INSERT INTO giveaways (id, kind, title, winners, ends_at, status, created_by, created_at)
       VALUES (30, 'giveaway', 'Closed GW', 1, ?1, 'closed', ?2, ?3)`,
    )
      .bind(now - 60, STAFF_ID, now - 600)
      .run();

    let lastStatus = 200;
    for (let i = 0; i < 11; i++) {
      const res = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/owner/giveaways/30/reroll`, {
          method: 'POST',
          headers: {
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${ownerSess.sessionId}`,
            'X-CSRF-Token': ownerSess.csrfToken,
          },
        }),
        workerEnv,
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    const rlEvent = await testEnv.DB.prepare(
      "SELECT kind FROM security_events WHERE kind = 'rate_limit_hit' AND user_id = ?1",
    )
      .bind(OWNER_ID)
      .first<{ kind: string }>();
    expect(rlEvent?.kind).toBe('rate_limit_hit');
  });
});
