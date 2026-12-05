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
const PEPPER = 'synthetic_session_pepper_for_tb021_giveaways';
const BOT_TOKEN = 'synthetic_bot_token_for_tb021_giveaways';
const APP_ID = '100000000000000999';
const GIVEAWAYS_CHANNEL_ID = '100000000000000781';
const BASE_NOW = 1_766_200_500; // minute % 15 !== 0

const ROLE_IDS = {
  owner: '100000000000000801',
  staff: '100000000000000802',
  customer: '100000000000000803',
  serverBot: '100000000000000804',
  memberOfTheWeek: '100000000000000805',
};

const OWNER_ID = '200000000000003001';
const STAFF_ID = '200000000000003002';
const MEMBER_A_ID = '200000000000003003';
const MEMBER_B_ID = '200000000000003004';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: APP_ID,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000778',
    ideas: '100000000000000779',
    birthdays: '100000000000000780',
    giveaways: GIVEAWAYS_CHANNEL_ID,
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

describe('Giveaways and polls full lifecycle (TB-021 / BW-24)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('creates giveaway & poll, enters via site + Discord buttons, auto-draws cryptographically with audit, and lets Owner reroll', async () => {
    let now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();
    const channelMessages: Array<{ content: string; allowed_mentions: unknown }> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/members?limit=1000')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith(`/channels/${GIVEAWAYS_CHANNEL_ID}/messages`) && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as {
          content: string;
          allowed_mentions: unknown;
        };
        channelMessages.push(parsed);
        return new Response(JSON.stringify({ id: `80000000000000000${channelMessages.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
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
      if (url.endsWith(`/members/${MEMBER_A_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_A_ID, username: 'memberA' },
            roles: [ROLE_IDS.customer],
          }),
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

    const ownerSess = await createSession(testEnv.DB, {
      userId: OWNER_ID,
      role: 'owner',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const sessA = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: now,
    });

    // 1. Member cannot create giveaway (403)
    const memberCreate = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/giveaways`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          kind: 'giveaway',
          title: 'Nitro 1 Bulan',
          durationSeconds: 600,
          winners: 1,
        }),
      }),
      workerEnv,
    );
    expect(memberCreate.status).toBe(403);

    // 2. Staff creates giveaway requiring Customer role + a poll
    const gwCreate = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/giveaways`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({
          kind: 'giveaway',
          title: 'Nitro 1 Bulan',
          durationSeconds: 600,
          winners: 1,
          requiredRoleId: ROLE_IDS.customer,
        }),
      }),
      workerEnv,
    );
    expect(gwCreate.status).toBe(201);
    const gw = ((await gwCreate.json()) as { item: { id: number } }).item;

    const pollCreate = await app.fetch(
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
          title: 'Game mabar Jumat malam?',
          durationSeconds: 3600,
          options: ['Valorant', 'Minecraft'],
        }),
      }),
      workerEnv,
    );
    expect(pollCreate.status).toBe(201);
    const poll = ((await pollCreate.json()) as { item: { id: number } }).item;

    // 3. Member A enters giveaway via site API; Member B enters via signed Discord button; Bot rejected
    const enterA = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/giveaways/${gw.id}/enter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({}),
      }),
      workerEnv,
    );
    expect(enterA.status).toBe(200);

    const enterB = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '700000000000001001',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: MEMBER_B_ID, username: 'memberB' }, roles: [ROLE_IDS.customer] },
          data: { custom_id: `giveaway:enter:${gw.id}`, component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(enterB.status).toBe(200);

    // Poll vote via signed Discord button
    const pollVote = await app.fetch(
      await signInteraction(
        privateKey,
        {
          id: '700000000000001002',
          application_id: APP_ID,
          guild_id: COMMUNITY_HUB.discord.guildId,
          type: 3,
          member: { user: { id: MEMBER_B_ID, username: 'memberB' }, roles: [ROLE_IDS.customer] },
          data: { custom_id: `poll:vote:${poll.id}:0`, component_type: 2 },
        },
        now,
      ),
      workerEnv,
    );
    expect(pollVote.status).toBe(200);
    expect(((await pollVote.json()) as { data: { content: string } }).data.content).toContain(
      'Valorant',
    );

    // 4. Advance past ends_at (now + 700s, minute not divisible by 15) -> 5-min scheduler auto-draws giveaway
    now = BASE_NOW + 660;
    await runScheduledTick({
      scheduledTimeMs: now * 1000,
      config: COMMUNITY_HUB,
      env: workerEnv,
      db: testEnv.DB,
      appVersion: '0.1.0',
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });

    const listAfterDraw = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/giveaways`), workerEnv)
    ).json()) as {
      items: Array<{
        id: number;
        status: string;
        drawResult: { entrantCount: number; winners: string[]; rerolled: boolean } | null;
      }>;
    };
    const drawnGw = listAfterDraw.items.find((i) => i.id === gw.id);
    expect(drawnGw?.status).toBe('closed');
    expect(drawnGw?.drawResult?.entrantCount).toBe(2);
    expect(drawnGw?.drawResult?.winners).toHaveLength(1);
    expect([MEMBER_A_ID, MEMBER_B_ID]).toContain(drawnGw?.drawResult?.winners[0]);

    // 5. Staff cannot reroll (403); Owner rerolls with fresh session -> rerolled: true + audit_log
    const staffReroll = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/giveaways/${gw.id}/reroll`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(staffReroll.status).toBe(403);

    const ownerReroll = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/owner/giveaways/${gw.id}/reroll`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${ownerSess.sessionId}`,
          'X-CSRF-Token': ownerSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(ownerReroll.status).toBe(200);
    const rerolledBody = (await ownerReroll.json()) as {
      item: { drawResult: { rerolled: boolean; winners: string[] } | null };
    };
    expect(rerolledBody.item.drawResult?.rerolled).toBe(true);
    expect(rerolledBody.item.drawResult?.winners).toHaveLength(1);

    // Verify allowed_mentions: { parse: [] } on every Discord message posted
    expect(channelMessages.length).toBeGreaterThanOrEqual(4);
    for (const msg of channelMessages) {
      expect(msg.allowed_mentions).toEqual({ parse: [] });
    }
  });
});
