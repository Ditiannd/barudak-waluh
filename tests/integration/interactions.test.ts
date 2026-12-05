import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';

type TestEnv = {
  DB: D1Database;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const APP_ID = '100000000000000888';
const BASE_NOW = 1_765_900_000;
const STAFF_ALERT_WEBHOOK = [
  'https://discord.com',
  'api',
  'webhooks',
  '123456789012345678',
  'synthetic_t040_alert_token',
].join('/');

const INTERACTIONS_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: APP_ID,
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

async function makeSignedRequest(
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

describe('POST /discord/interactions endpoint (T-040 / J1 / SECURITY.md §9, §15 #13)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('answers signed PING with PONG, blocks replays with 401, and handles /site, /link, and /event with allowed_mentions none', async () => {
    const now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_PUBLIC_KEY: publicKeyHex,
      WEBHOOK_STAFFALERT: STAFF_ALERT_WEBHOOK,
    };
    const app = createApp({
      hubConfig: INTERACTIONS_HUB,
      nowSeconds: () => now,
      sleepFn: async () => {},
    });

    // 1. Signed PING -> 200 { type: 1 } with no-store & noindex
    const pingPayload = { id: '300000000000001001', application_id: APP_ID, type: 1 };
    const pingRes = await app.fetch(
      await makeSignedRequest(privateKey, pingPayload, now),
      workerEnv,
    );
    expect(pingRes.status).toBe(200);
    expect(pingRes.headers.get('Cache-Control')).toBe('no-store');
    expect(pingRes.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await pingRes.json()).toEqual({ type: 1 });

    // 2. Replaying the exact same interaction ID -> 401 + signature_failure logged
    const replayRes = await app.fetch(
      await makeSignedRequest(privateKey, pingPayload, now),
      workerEnv,
    );
    expect(replayRes.status).toBe(401);

    // 3. Signed /site command -> ephemeral response with allowed_mentions: { parse: [] }
    const siteRes = await app.fetch(
      await makeSignedRequest(
        privateKey,
        {
          id: '300000000000001002',
          application_id: APP_ID,
          type: 2,
          data: { name: 'site' },
        },
        now,
      ),
      workerEnv,
    );
    expect(siteRes.status).toBe(200);
    const siteBody = (await siteRes.json()) as {
      type: number;
      data: { content: string; flags: number; allowed_mentions: { parse: string[] } };
    };
    expect(siteBody.type).toBe(4);
    expect(siteBody.data.flags).toBe(64);
    expect(siteBody.data.allowed_mentions).toEqual({ parse: [] });
    expect(siteBody.data.content).toContain(INTERACTIONS_HUB.site.url);

    // 4. Signed /link command with source option -> normalized /join/<source>
    const linkRes = await app.fetch(
      await makeSignedRequest(
        privateKey,
        {
          id: '300000000000001003',
          application_id: APP_ID,
          type: 2,
          data: { name: 'link', options: [{ name: 'source', type: 3, value: 'TikTok' }] },
        },
        now,
      ),
      workerEnv,
    );
    expect(linkRes.status).toBe(200);
    const linkBody = (await linkRes.json()) as { data: { content: string } };
    expect(linkBody.data.content).toContain('/join/tiktok');

    // 5. Signed /event command reads cached events from D1
    await testEnv.DB.prepare(
      `INSERT INTO cache_entries (key, value, fetched_at, ttl_seconds)
       VALUES (?1, ?2, ?3, 300)`,
    )
      .bind(
        `events:guild:${INTERACTIONS_HUB.discord.guildId}`,
        JSON.stringify({
          events: [
            {
              id: '400000000000001001',
              name: 'Mabar Malam Minggu',
              description: null,
              scheduledStartTime: '2026-12-06T13:00:00.000Z',
              scheduledEndTime: null,
              status: 'scheduled',
              location: 'Voice #1',
              userCount: 8,
            },
          ],
        }),
        now,
      )
      .run();

    const eventRes = await app.fetch(
      await makeSignedRequest(
        privateKey,
        {
          id: '300000000000001004',
          application_id: APP_ID,
          type: 2,
          data: { name: 'event' },
        },
        now,
      ),
      workerEnv,
    );
    expect(eventRes.status).toBe(200);
    const eventBody = (await eventRes.json()) as { data: { content: string } };
    expect(eventBody.data.content).toContain('Mabar Malam Minggu');

    // 6. Cross-application mismatch -> 401
    const wrongAppRes = await app.fetch(
      await makeSignedRequest(
        privateKey,
        { id: '300000000000001005', application_id: '999999999999999999', type: 1 },
        now,
      ),
      workerEnv,
    );
    expect(wrongAppRes.status).toBe(401);
  });

  it('rejects invalid signatures with 401, records security_events, and alerts staff on a 5+ signature-failure burst', async () => {
    const now = BASE_NOW;
    const { publicKeyHex } = await generateEd25519Keypair();
    const webhookCalls: string[] = [];

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/webhooks/')) {
        webhookCalls.push(url);
        return new Response(JSON.stringify({ id: '300000000000008888' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_PUBLIC_KEY: publicKeyHex,
      WEBHOOK_STAFFALERT: STAFF_ALERT_WEBHOOK,
    };
    const app = createApp({
      hubConfig: INTERACTIONS_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    for (let i = 0; i < 5; i++) {
      const badRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/discord/interactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Signature-Ed25519': '0'.repeat(128),
            'X-Signature-Timestamp': String(now),
          },
          body: JSON.stringify({ id: `30000000000000200${i}`, application_id: APP_ID, type: 1 }),
        }),
        workerEnv,
      );
      expect(badRes.status).toBe(401);
    }

    const failureCount = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE kind = 'signature_failure'",
    ).first<{ n: number }>();
    expect(Number(failureCount?.n ?? 0)).toBeGreaterThanOrEqual(5);
    expect(webhookCalls).toHaveLength(1);
  });

  it('accepts Discord Components V2 MESSAGE_COMPONENT button clicks with integer data.id and nullable fields', async () => {
    const now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      DISCORD_PUBLIC_KEY: publicKeyHex,
    };
    const app = createApp({
      hubConfig: INTERACTIONS_HUB,
      nowSeconds: () => now,
      sleepFn: async () => {},
    });

    await testEnv.DB.prepare(
      `INSERT INTO lfg_posts (id, author_id, game, note, starts_at, slots, status, created_at)
       VALUES (1, '200000000000000111', 'Valorant', NULL, ?1, 4, 'open', ?2)`,
    )
      .bind(now + 1800, now)
      .run();
    await testEnv.DB.prepare(
      'INSERT INTO lfg_joins (post_id, user_id, created_at) VALUES (1, ?, ?)',
    )
      .bind('200000000000000111', now)
      .run();

    const buttonPayload = {
      id: '300000000000009001',
      application_id: APP_ID,
      type: 3,
      guild_id: INTERACTIONS_HUB.discord.guildId,
      channel_id: '300000000000009010',
      token: 'synthetic_interaction_token_v2',
      member: {
        user: {
          id: '200000000000000222',
          username: 'tester_waluh',
          global_name: null,
        },
        roles: ['1570293176261152848'],
      },
      user: null,
      data: {
        id: 2,
        component_type: 2,
        custom_id: 'mabar:join:1',
        values: null,
      },
    };

    const res = await app.fetch(await makeSignedRequest(privateKey, buttonPayload, now), workerEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { type: number; data: { content: string; flags: number } };
    expect(body.type).toBe(4);
    expect(body.data.flags).toBe(64);
    expect(body.data.content).toContain('Valorant');
    expect(body.data.content).toContain('2/4');
  });
});
