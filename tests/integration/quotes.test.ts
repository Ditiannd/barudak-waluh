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
const SITE_ORIGIN = new URL(hubConfig.site.url).origin;
const PEPPER = 'synthetic_session_pepper_for_t023_quotes_tests';
const BOT_TOKEN = 'synthetic_bot_token_for_t023_quotes_tests';
const APP_ID = '100000000000000889';
const QUOTES_CHANNEL_ID = '100000000000000790';
const BASE_NOW = 1_766_300_000;

const ROLE_IDS = {
  owner: '100000000000000601',
  staff: '100000000000000602',
  customer: '100000000000000603',
  serverBot: '100000000000000604',
  memberOfTheWeek: '100000000000000605',
};

const MEMBER_ID = '200000000000006001';
const STAFF_ID = '200000000000006002';
const AUTHOR_ID = '200000000000006003';
const TARGET_MSG_ID = '300000000000006101';

const QUOTES_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: APP_ID,
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    quotes: QUOTES_CHANNEL_ID,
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

async function makeSignedInteractionRequest(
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

function buildContextMenuPayload(overrides: {
  id: string;
  guildId?: string | null;
  actorId?: string;
  actorRoles?: string[];
  targetMessageId?: string;
  targetAuthor?: { id: string; username: string; global_name?: string | null; bot?: boolean };
  content?: string;
  commandName?: string;
}) {
  const targetMsgId = overrides.targetMessageId ?? TARGET_MSG_ID;
  const targetAuthor = overrides.targetAuthor ?? {
    id: AUTHOR_ID,
    username: 'nanda',
    global_name: 'Nanda Waluh',
    bot: false,
  };
  return {
    id: overrides.id,
    application_id: APP_ID,
    type: 2,
    ...(overrides.guildId === undefined
      ? { guild_id: QUOTES_HUB.discord.guildId }
      : overrides.guildId === null
        ? {}
        : { guild_id: overrides.guildId }),
    channel_id: QUOTES_CHANNEL_ID,
    member: {
      user: {
        id: overrides.actorId ?? STAFF_ID,
        username: 'staff_user',
        bot: false,
      },
      roles: overrides.actorRoles ?? [ROLE_IDS.staff],
    },
    data: {
      id: '300000000000006099',
      name: overrides.commandName ?? 'Send to website',
      type: 3,
      target_id: targetMsgId,
      resolved: {
        messages: {
          [targetMsgId]: {
            id: targetMsgId,
            channel_id: QUOTES_CHANNEL_ID,
            content:
              overrides.content ?? 'Ngopi bareng @everyone cek https://spam.example biar semangat!',
            timestamp: '2026-12-10T12:00:00.000Z',
            author: targetAuthor,
          },
        },
      },
    },
  };
}

describe('Quote Wall (D3) & Discord Message Context Menu (J2) (T-023)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('returns 404 for quote endpoints when modules.community is disabled', async () => {
    const app = createApp({
      hubConfig: { ...QUOTES_HUB, modules: { ...QUOTES_HUB.modules, community: false } },
      nowSeconds: () => BASE_NOW,
    });
    const res = await app.fetch(new Request(`${SITE_ORIGIN}/api/quotes`), {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
    });
    expect(res.status).toBe(404);
  });

  it('curates via J2 context menu, serves GET /api/quotes, enforces staff hide/unhide + audit_log, and clears on DELETE /api/me', async () => {
    const now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${MEMBER_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_ID, username: 'member_one' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: STAFF_ID, username: 'staff_one' },
            roles: [ROLE_IDS.staff],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/channels/${QUOTES_CHANNEL_ID}/messages`)) {
        // Return an extra curated human quote and a hidden bot message to verify sync & filtering
        return new Response(
          JSON.stringify([
            {
              id: '300000000000006201',
              channel_id: QUOTES_CHANNEL_ID,
              content: 'Jangan lupa minum air putih!',
              timestamp: '2026-12-09T09:00:00.000Z',
              author: {
                id: MEMBER_ID,
                username: 'member_one',
                global_name: 'Member Satu',
                bot: false,
              },
            },
            {
              id: '300000000000006202',
              channel_id: QUOTES_CHANNEL_ID,
              content: 'Bot quote card should be ignored',
              timestamp: '2026-12-09T10:00:00.000Z',
              author: {
                id: '200000000000006999',
                username: 'Make it a Quote',
                bot: false,
              },
            },
          ]),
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
      hubConfig: QUOTES_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // 1. Cross-guild context menu interaction -> 401
    const wrongGuildRes = await app.fetch(
      await makeSignedInteractionRequest(
        privateKey,
        buildContextMenuPayload({ id: '300000000000007001', guildId: '999999999999999999' }),
        now,
      ),
      workerEnv,
    );
    expect(wrongGuildRes.status).toBe(401);

    // 2. Non-staff member invoking "Send to website" -> ephemeral denial + role_check_denied
    const nonStaffCtxRes = await app.fetch(
      await makeSignedInteractionRequest(
        privateKey,
        buildContextMenuPayload({
          id: '300000000000007002',
          actorId: MEMBER_ID,
          actorRoles: [ROLE_IDS.customer],
        }),
        now,
      ),
      workerEnv,
    );
    expect(nonStaffCtxRes.status).toBe(200);
    const nonStaffCtxBody = (await nonStaffCtxRes.json()) as {
      type: number;
      data: { content: string; flags: number; allowed_mentions: { parse: string[] } };
    };
    expect(nonStaffCtxBody.type).toBe(4);
    expect(nonStaffCtxBody.data.flags).toBe(64);
    expect(nonStaffCtxBody.data.allowed_mentions).toEqual({ parse: [] });
    expect(nonStaffCtxBody.data.content).toContain('Staff');

    // 3. Bot / hidden-bot target message rejected ephemerally
    const botTargetRes = await app.fetch(
      await makeSignedInteractionRequest(
        privateKey,
        buildContextMenuPayload({
          id: '300000000000007003',
          targetAuthor: { id: '200000000000006888', username: 'Discortics™', bot: false },
        }),
        now,
      ),
      workerEnv,
    );
    expect(botTargetRes.status).toBe(200);
    const botTargetBody = (await botTargetRes.json()) as { data: { content: string } };
    expect(botTargetBody.data.content).toContain('bot');

    // 4. Staff invokes "Send to website" on valid human message -> upserts sanitized quote + audit_log
    const okCtxRes = await app.fetch(
      await makeSignedInteractionRequest(
        privateKey,
        buildContextMenuPayload({ id: '300000000000007004' }),
        now,
      ),
      workerEnv,
    );
    expect(okCtxRes.status).toBe(200);
    const okCtxBody = (await okCtxRes.json()) as {
      type: number;
      data: { content: string; flags: number; allowed_mentions: { parse: string[] } };
    };
    expect(okCtxBody.type).toBe(4);
    expect(okCtxBody.data.flags).toBe(64);
    expect(okCtxBody.data.allowed_mentions).toEqual({ parse: [] });
    expect(okCtxBody.data.content).toContain('Nanda Waluh');

    const curateAudit = await testEnv.DB.prepare(
      "SELECT actor_id, action, target, detail FROM audit_log WHERE action = 'quote_curated'",
    ).first<{ actor_id: string; action: string; target: string; detail: string }>();
    expect(curateAudit?.actor_id).toBe(STAFF_ID);
    expect(curateAudit?.target).toBe(TARGET_MSG_ID);
    expect(curateAudit?.detail).not.toContain('Ngopi bareng');

    // 5. GET /api/quotes -> 200, Cache-Control: public, s-maxage=300, newest first, bots excluded
    const publicRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/quotes`), workerEnv);
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('Cache-Control')).toBe('public, s-maxage=300');
    const publicBody = (await publicRes.json()) as {
      quotes: Array<Record<string, unknown>>;
      stale: boolean;
    };
    expect(publicBody.stale).toBe(false);
    expect(publicBody.quotes).toHaveLength(2);
    expect(publicBody.quotes[0]?.messageId).toBe(TARGET_MSG_ID);
    expect(publicBody.quotes[0]?.content).toBe('Ngopi bareng cek biar semangat!');
    expect(publicBody.quotes[0]).not.toHaveProperty('authorId');
    expect(publicBody.quotes[1]?.messageId).toBe('300000000000006201');

    // 6. Staff moderation: non-staff gets 403, missing CSRF gets 403
    const memberSess = await createSession(testEnv.DB, {
      userId: MEMBER_ID,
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

    const nonStaffPatchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes/${TARGET_MSG_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${memberSess.sessionId}`,
          'X-CSRF-Token': memberSess.csrfToken,
        },
        body: JSON.stringify({ hidden: true }),
      }),
      workerEnv,
    );
    expect(nonStaffPatchRes.status).toBe(403);

    const noCsrfPatchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes/${TARGET_MSG_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
        },
        body: JSON.stringify({ hidden: true }),
      }),
      workerEnv,
    );
    expect(noCsrfPatchRes.status).toBe(403);

    // 7. Staff hides TARGET_MSG_ID -> audit_log written & public cache invalidated
    const hideRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes/${TARGET_MSG_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ hidden: true }),
      }),
      workerEnv,
    );
    expect(hideRes.status).toBe(200);
    const hideBody = (await hideRes.json()) as { ok: true; quote: { hidden: boolean } };
    expect(hideBody.quote.hidden).toBe(true);

    const hideAudit = await testEnv.DB.prepare(
      "SELECT actor_id, target FROM audit_log WHERE action = 'quote_hidden'",
    ).first<{ actor_id: string; target: string }>();
    expect(hideAudit).toEqual({ actor_id: STAFF_ID, target: TARGET_MSG_ID });

    const afterHidePublic = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/quotes`), workerEnv)
    ).json()) as { quotes: Array<{ messageId: string }> };
    expect(afterHidePublic.quotes.map((q) => q.messageId)).toEqual(['300000000000006201']);

    // Staff list still sees hidden quote
    const staffListRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes`, {
        headers: { Cookie: `__Host-session=${staffSess.sessionId}` },
      }),
      workerEnv,
    );
    expect(staffListRes.status).toBe(200);
    const staffListBody = (await staffListRes.json()) as {
      quotes: Array<{ messageId: string; hidden: boolean }>;
    };
    expect(staffListBody.quotes.find((q) => q.messageId === TARGET_MSG_ID)?.hidden).toBe(true);

    // 8. Staff unhides TARGET_MSG_ID -> audit_log written & public cache refreshed
    const unhideRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes/${TARGET_MSG_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ hidden: false }),
      }),
      workerEnv,
    );
    expect(unhideRes.status).toBe(200);

    const unhideAudit = await testEnv.DB.prepare(
      "SELECT actor_id, target FROM audit_log WHERE action = 'quote_unhidden'",
    ).first<{ actor_id: string; target: string }>();
    expect(unhideAudit).toEqual({ actor_id: STAFF_ID, target: TARGET_MSG_ID });

    // 9. Member data export & deletion removes their quote and invalidates quotes cache
    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${memberSess.sessionId}` },
      }),
      workerEnv,
    );
    expect(exportRes.status).toBe(200);
    const exportBody = (await exportRes.json()) as { quotes: Array<{ messageId: string }> };
    expect(exportBody.quotes.map((q) => q.messageId)).toEqual(['300000000000006201']);

    const delRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${memberSess.sessionId}`,
          'X-CSRF-Token': memberSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(delRes.status).toBe(200);
    const remainingMemberQuote = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM quotes WHERE author_id = ?1',
    )
      .bind(MEMBER_ID)
      .first<{ n: number }>();
    expect(Number(remainingMemberQuote?.n ?? 0)).toBe(0);
  });

  it('handles Discord outage gracefully on GET /api/quotes and enforces read_only_mode on J2 and PATCH', async () => {
    const now = BASE_NOW;
    const { privateKey, publicKeyHex } = await generateEd25519Keypair();

    // Pre-populate one D1 quote
    await testEnv.DB.prepare(
      `INSERT INTO quotes (message_id, channel_id, author_id, author_name, content, hidden, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)`,
    )
      .bind(
        TARGET_MSG_ID,
        QUOTES_CHANNEL_ID,
        AUTHOR_ID,
        'Nanda',
        'Tetap santai walau lag.',
        now - 60,
      )
      .run();

    // Mock Discord failing with 500
    const failingFetch = vi.fn<typeof fetch>(async () => new Response('down', { status: 500 }));
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
      DISCORD_PUBLIC_KEY: publicKeyHex,
    };
    const app = createApp({
      hubConfig: QUOTES_HUB,
      fetchFn: failingFetch,
      sleepFn: async () => {},
      nowSeconds: () => now,
    });

    // GET /api/quotes still returns 200 with saved D1 quotes and stale: true
    const degradedRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/quotes`), workerEnv);
    expect(degradedRes.status).toBe(200);
    const degradedBody = (await degradedRes.json()) as {
      quotes: Array<{ messageId: string }>;
      stale: boolean;
    };
    expect(degradedBody.stale).toBe(true);
    expect(degradedBody.quotes.map((q) => q.messageId)).toEqual([TARGET_MSG_ID]);

    // Enable global read_only_mode
    await writeBooleanFlag(testEnv.DB, 'read_only_mode', true, STAFF_ID, now);

    // Context menu J2 must refuse writes under read_only_mode
    const roCtxRes = await app.fetch(
      await makeSignedInteractionRequest(
        privateKey,
        buildContextMenuPayload({
          id: '300000000000007099',
          targetMessageId: '300000000000006999',
          content: 'Should not insert during read only',
        }),
        now,
      ),
      workerEnv,
    );
    expect(roCtxRes.status).toBe(200);
    const roCtxBody = (await roCtxRes.json()) as { data: { content: string; flags: number } };
    expect(roCtxBody.data.flags).toBe(64);
    expect(roCtxBody.data.content).toContain('baca-saja');

    const insertedDuringRo = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM quotes WHERE message_id = ?1',
    )
      .bind('300000000000006999')
      .first<{ n: number }>();
    expect(Number(insertedDuringRo?.n ?? 0)).toBe(0);

    // PATCH /api/staff/quotes/:messageId must return 503 under read_only_mode
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: now,
    });
    const roPatchRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/quotes/${TARGET_MSG_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ hidden: true }),
      }),
      workerEnv,
    );
    expect(roPatchRes.status).toBe(503);
  });

  it('enforces 60/min/IP rate limit on GET /api/quotes and records rate_limit_hit', async () => {
    const now = BASE_NOW;
    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      SESSION_PEPPER: PEPPER,
    };
    const app = createApp({
      hubConfig: QUOTES_HUB,
      nowSeconds: () => now,
    });

    for (let i = 0; i < 60; i += 1) {
      const okRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/quotes`, {
          headers: { 'CF-Connecting-IP': '198.51.100.42' },
        }),
        workerEnv,
      );
      expect(okRes.status).toBe(200);
    }

    const limitedRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/quotes`, {
        headers: { 'CF-Connecting-IP': '198.51.100.42' },
      }),
      workerEnv,
    );
    expect(limitedRes.status).toBe(429);
    expect(Number(limitedRes.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);

    const rlEvent = await testEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM security_events WHERE kind = 'rate_limit_hit'",
    ).first<{ n: number }>();
    expect(Number(rlEvent?.n ?? 0)).toBeGreaterThanOrEqual(1);
  });
});
