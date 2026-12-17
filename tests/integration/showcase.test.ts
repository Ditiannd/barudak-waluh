import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { mirrorDiscordAttachmentToR2 } from '../../apps/api/src/lib/media-storage';

type TestEnv = {
  DB: D1Database;
  MEDIA: R2Bucket;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_tb027_showcase';
const BOT_TOKEN = 'synthetic_bot_token_for_tb027_showcase';
const NOW = 1_765_900_000;

const ROLE_IDS = {
  owner: '100000000000000801',
  staff: '100000000000000802',
  customer: '100000000000000803',
  serverBot: '100000000000000804',
  memberOfTheWeek: '100000000000000805',
};

const STAFF_ID = '200000000000008001';
const MEMBER_A_ID = '200000000000008002';
const MEMBER_B_ID = '200000000000008003';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: { ...hubConfig.discord, roleIds: ROLE_IDS },
  channels: {
    ...hubConfig.channels,
    media: '100000000000000877',
    lfg: '100000000000000878',
    ideas: '100000000000000879',
    birthdays: '100000000000000880',
    giveaways: '100000000000000881',
  },
  modules: { ...hubConfig.modules, community: true },
};

function makePng(width: number, height: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(24);
  const bytes = new Uint8Array(buf);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(buf);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeWebp(width: number, height: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(30);
  const bytes = new Uint8Array(buf);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

describe('Showcase R2 uploads, re-encoding, staff approval, and T-050 media mirror (TB-027 / BW-31)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces fail-closed re-encoding, rejects SVG/oversized PNG, gates R2 serving on staff approval, handles reports, daily 3/day limit, and DELETE /api/me R2 cleanup', async () => {
    const channelMessages: Array<{ content: string; allowed_mentions: { parse: string[] } }> = [];

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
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
      if (url.endsWith(`/members/${MEMBER_B_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_B_ID, username: 'memberB' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/channels/${COMMUNITY_HUB.channels.media}/messages`)) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          content: string;
          allowed_mentions: { parse: string[] };
        };
        channelMessages.push(body);
        return new Response(JSON.stringify({ id: '900000000000008099' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://cdn.discordapp.com/attachments/')) {
        return new Response(makePng(1200, 800), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const workerEnv = {
      ENVIRONMENT: 'local',
      DB: testEnv.DB,
      MEDIA: testEnv.MEDIA,
      SESSION_PEPPER: PEPPER,
      DISCORD_BOT_TOKEN: BOT_TOKEN,
    };

    const sessA = await createSession(testEnv.DB, {
      userId: MEMBER_A_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: NOW,
    });
    const sessB = await createSession(testEnv.DB, {
      userId: MEMBER_B_ID,
      role: 'member',
      pepper: PEPPER,
      nowSeconds: NOW,
    });
    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: NOW,
    });

    // 1. Without IMAGES binding or reencodeImage hook, image upload fails closed (503)
    const appNoReencoder = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => NOW,
    });
    const fdNoReenc = new FormData();
    fdNoReenc.append('file', new Blob([makePng(800, 600)], { type: 'image/png' }), 'evil.png');
    fdNoReenc.append('caption', 'No reencoder');
    const failClosed = await appNoReencoder.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: fdNoReenc,
      }),
      workerEnv,
    );
    expect(failClosed.status).toBe(503);

    // Now test with re-encoder active (simulating Cloudflare Images binding output: 1200x800 WebP)
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => NOW,
      reencodeImage: async () => ({ bytes: makeWebp(1200, 800), contentType: 'image/webp' }),
    });

    // 2. Rejects spoofed SVG labeled as image/png (400)
    const fdSvg = new FormData();
    fdSvg.append(
      'file',
      new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], {
        type: 'image/png',
      }),
      'spoof.png',
    );
    const svgRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: fdSvg,
      }),
      workerEnv,
    );
    expect(svgRes.status).toBe(400);

    // 2b. Failed uploads (400 dimensions_exceeded, 400 invalid clip URL, plus earlier 503 & 400 SVG)
    // must NOT burn the member's 3/day upload quota!
    const fdTooWide = new FormData();
    fdTooWide.append(
      'file',
      new Blob([makePng(4032, 3024)], { type: 'image/png' }),
      'IMG_5204.png',
    );
    const tooWideRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: fdTooWide,
      }),
      workerEnv,
    );
    expect(tooWideRes.status).toBe(400);

    const badClipRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({ kind: 'clip', url: 'https://evil.example/not-youtube' }),
      }),
      workerEnv,
    );
    expect(badClipRes.status).toBe(400);

    // Despite 4 failed attempts above, sessB still has all 3 daily showcase uploads available
    for (let i = 0; i < 3; i++) {
      const okAfterFailures = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/showcase`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${sessB.sessionId}`,
            'X-CSRF-Token': sessB.csrfToken,
          },
          body: JSON.stringify({
            kind: 'clip',
            url: `https://youtu.be/memberBclip${i}`,
            caption: `Recovered ${i}`,
          }),
        }),
        workerEnv,
      );
      expect(okAfterFailures.status).toBe(201);
    }

    const fourthBRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({
          kind: 'clip',
          url: 'https://youtu.be/memberBclip4',
          caption: 'Over quota',
        }),
      }),
      workerEnv,
    );
    expect(fourthBRes.status).toBe(429);

    // 3. Valid PNG upload -> re-encoded to WebP under random key, stored in R2, status=pending
    const fdValid = new FormData();
    fdValid.append(
      'file',
      new Blob([makePng(2400, 1600)], { type: 'image/png' }),
      'my-secret-filename.png',
    );
    fdValid.append('caption', 'Clutch ace @everyone');
    const uploadRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: fdValid,
      }),
      workerEnv,
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      item: { id: number; imageUrl: string; status: string; caption: string };
    };
    expect(uploaded.item.status).toBe('pending');
    expect(uploaded.item.caption).not.toContain('@everyone');
    expect(uploaded.item.imageUrl).toMatch(/^\/api\/media\/showcase\/[a-f0-9]{32}\.webp$/);
    expect(uploaded.item.imageUrl).not.toContain('my-secret-filename');

    // Pending image is hidden from anonymous GET /api/showcase and anonymous GET /api/media/...
    const anonListPending = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/showcase`), workerEnv)
    ).json()) as { items: unknown[] };
    expect(anonListPending.items).toHaveLength(0);

    const anonMediaPending = await app.fetch(
      new Request(`${SITE_ORIGIN}${uploaded.item.imageUrl}`),
      workerEnv,
    );
    expect(anonMediaPending.status).toBe(404);

    // Author can preview their own pending image (private, no-store)
    const authorMediaPending = await app.fetch(
      new Request(`${SITE_ORIGIN}${uploaded.item.imageUrl}`, {
        headers: { Cookie: `__Host-session=${sessA.sessionId}` },
      }),
      workerEnv,
    );
    expect(authorMediaPending.status).toBe(200);
    expect(authorMediaPending.headers.get('Content-Type')).toBe('image/webp');
    expect(authorMediaPending.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // 4. Staff sees pending item and approves it -> posts to #media with allowed_mentions none
    const staffQueue = (await (
      await app.fetch(
        new Request(`${SITE_ORIGIN}/api/staff/showcase`, {
          headers: { Cookie: `__Host-session=${staffSess.sessionId}` },
        }),
        workerEnv,
      )
    ).json()) as { items: Array<{ id: number }> };
    expect(staffQueue.items.map((i) => i.id)).toContain(uploaded.item.id);

    const approveRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/staff/showcase/${uploaded.item.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'approved' }),
      }),
      workerEnv,
    );
    expect(approveRes.status).toBe(200);
    expect(channelMessages).toHaveLength(1);
    expect(channelMessages[0]?.allowed_mentions).toEqual({ parse: [] });

    // Now anonymous viewers see it in GET /api/showcase and can load the R2 image
    const anonMediaApproved = await app.fetch(
      new Request(`${SITE_ORIGIN}${uploaded.item.imageUrl}`),
      workerEnv,
    );
    expect(anonMediaApproved.status).toBe(200);
    expect(anonMediaApproved.headers.get('Cache-Control')).toContain('public');

    // 5. Member B reports approved item -> immediately moves back to pending + creates queue_items report
    const reportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase/${uploaded.item.id}/report`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(reportRes.status).toBe(200);
    const afterReportMedia = await app.fetch(
      new Request(`${SITE_ORIGIN}${uploaded.item.imageUrl}`),
      workerEnv,
    );
    expect(afterReportMedia.status).toBe(404);

    // 6. Member A submits 2 more clips (hitting 3/day limit); 4th returns 429 RATE_LIMITED
    for (let i = 0; i < 2; i++) {
      const clipRes = await app.fetch(
        new Request(`${SITE_ORIGIN}/api/showcase`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: SITE_ORIGIN,
            Cookie: `__Host-session=${sessA.sessionId}`,
            'X-CSRF-Token': sessA.csrfToken,
          },
          body: JSON.stringify({
            kind: 'clip',
            url: `https://youtu.be/clip${i}`,
            caption: `Clip ${i}`,
          }),
        }),
        workerEnv,
      );
      expect(clipRes.status).toBe(201);
    }
    const fourthRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/showcase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ kind: 'clip', url: 'https://youtu.be/clip4', caption: 'Too many' }),
      }),
      workerEnv,
    );
    expect(fourthRes.status).toBe(429);

    // 7. T-050 Discord attachment mirror stores in R2 & serves from /api/media/mirror/...
    const mirrored = await mirrorDiscordAttachmentToR2({
      db: testEnv.DB,
      bucket: testEnv.MEDIA,
      reencodeFn: async () => ({ bytes: makeWebp(640, 480), contentType: 'image/webp' }),
      attachmentId: '400000000000000001',
      messageId: '400000000000000002',
      sourceUrl: 'https://cdn.discordapp.com/attachments/1/2/shot.png',
      nowSeconds: NOW,
      fetchFn: mockFetch,
    });
    const mirrorServe = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/media/${mirrored.r2Key}`),
      workerEnv,
    );
    expect(mirrorServe.status).toBe(200);
    expect(mirrorServe.headers.get('Content-Type')).toBe('image/webp');

    // 8. GET /api/me/export lists showcaseItems; DELETE /api/me deletes both D1 rows AND R2 object
    const r2Key = uploaded.item.imageUrl.replace('/api/media/', '');
    expect(await testEnv.MEDIA.get(r2Key)).not.toBeNull();

    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${sessA.sessionId}` },
      }),
      workerEnv,
    );
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { showcaseItems: unknown[] };
    expect(exported.showcaseItems).toHaveLength(3);

    const delMe = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(delMe.status).toBe(200);
    expect(await testEnv.MEDIA.get(r2Key)).toBeNull();
  });
});
