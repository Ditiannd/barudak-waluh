import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import {
  SHOWCASE_MAX_IMAGE_BYTES,
  SongsListResponseSchema,
  isAllowedPlaylistEmbedUrl,
} from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { createApp } from '../../apps/api/src/index';
import { createSession } from '../../apps/api/src/auth/sessions';
import { writeBooleanFlag } from '../../apps/api/src/lib/kill-switch';
import { mirrorDiscordAttachmentToR2 } from '../../apps/api/src/lib/media-storage';
import { sendDailyBirthdayGreeting } from '../../apps/api/src/routes/birthdays';

type TestEnv = {
  DB: D1Database;
  MEDIA: R2Bucket;
  TEST_MIGRATIONS: D1Migration[];
};

const testEnv = env as unknown as TestEnv;
const SITE_ORIGIN = 'https://barudakwaluh.netlify.app';
const PEPPER = 'synthetic_session_pepper_for_r5_security_review';
const BOT_TOKEN = 'synthetic_bot_token_for_r5_security_review';
const BASE_NOW = Math.floor(Date.parse('2026-12-05T17:00:00Z') / 1000); // 00:00 Asia/Jakarta on Dec 6

const ROLE_IDS = {
  owner: '100000000000005001',
  staff: '100000000000005002',
  customer: '100000000000005003',
  serverBot: '100000000000005004',
  memberOfTheWeek: '100000000000005005',
};

const OWNER_ID = '200000000000050001';
const STAFF_ID = '200000000000050002';
const MEMBER_ID = '200000000000050003';

const R5_HUB = {
  ...hubConfig,
  discord: {
    ...hubConfig.discord,
    applicationId: '100000000000005000',
    roleIds: ROLE_IDS,
  },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000005008',
    ideas: '100000000000005009',
    birthdays: '100000000000005010',
    media: '100000000000005011',
    giveaways: '100000000000005012',
  },
  presence: {
    lanyardUsers: {
      R5Member: MEMBER_ID,
    },
  },
  modules: {
    ...hubConfig.modules,
    home: true,
    live: true,
    dashboard: true,
    community: true,
  },
};

function makeMinimalWebp(width = 64, height = 64): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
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

function makeEnv() {
  return {
    ENVIRONMENT: 'local',
    DB: testEnv.DB,
    MEDIA: testEnv.MEDIA,
    SESSION_PEPPER: PEPPER,
    DISCORD_BOT_TOKEN: BOT_TOKEN,
  };
}

describe('Release 5 Security Review regressions (T-089 / SR5-01..SR5-05)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('SR5-01: blocks redirects and enforces streaming 5 MB ceiling in mirrorDiscordAttachmentToR2 and Lanyard fetches', async () => {
    let seenRedirectOption: RequestRedirect | undefined;
    const oversizedMockFetch = vi.fn<typeof fetch>(async (_input, init) => {
      seenRedirectOption = init?.redirect;
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: {
          'Content-Type': 'image/webp',
          'Content-Length': String(SHOWCASE_MAX_IMAGE_BYTES + 1024),
        },
      });
    });

    await expect(
      mirrorDiscordAttachmentToR2({
        db: testEnv.DB,
        bucket: testEnv.MEDIA,
        attachmentId: '100000000000050101',
        messageId: '100000000000050102',
        sourceUrl: 'https://cdn.discordapp.com/attachments/1/2/big.webp',
        nowSeconds: BASE_NOW,
        fetchFn: oversizedMockFetch,
        reencodeFn: async () => ({ bytes: makeMinimalWebp(), contentType: 'image/webp' }),
      }),
    ).rejects.toThrow(/exceeds maximum allowed size/i);
    expect(seenRedirectOption).toBe('error');

    // Streaming overflow without Content-Length header is also rejected before full buffering
    const streamOverflowFetch = vi.fn<typeof fetch>(async () => {
      const chunk = new Uint8Array(1024 * 1024); // 1 MB chunk
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= 6) {
            controller.close();
            return;
          }
          sent += 1;
          controller.enqueue(chunk);
        },
      });
      return new Response(body, { status: 200 });
    });

    await expect(
      mirrorDiscordAttachmentToR2({
        db: testEnv.DB,
        bucket: testEnv.MEDIA,
        attachmentId: '100000000000050103',
        messageId: '100000000000050104',
        sourceUrl: 'https://cdn.discordapp.com/attachments/1/2/stream.webp',
        nowSeconds: BASE_NOW,
        fetchFn: streamOverflowFetch,
        reencodeFn: async () => ({ bytes: makeMinimalWebp(), contentType: 'image/webp' }),
      }),
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    // Lanyard stream fetch also passes redirect: 'error'
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'song_and_game', ?2)",
      ).bind(MEMBER_ID, BASE_NOW),
      testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'live_badge', ?2)",
      ).bind(MEMBER_ID, BASE_NOW),
    ]);
    let lanyardRedirect: RequestRedirect | undefined;
    const lanyardFetch = vi.fn<typeof fetch>(async (_input, init) => {
      lanyardRedirect = init?.redirect;
      return new Response(JSON.stringify({ success: true, data: { activities: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const app = createApp({
      hubConfig: R5_HUB,
      fetchFn: lanyardFetch,
      nowSeconds: () => BASE_NOW,
    });
    const streamsRes = await app.request(`${SITE_ORIGIN}/api/live/streams`, {}, makeEnv());
    expect(streamsRes.status).toBe(200);
    expect(lanyardRedirect).toBe('error');
  });

  it('SR5-02 & SR5-03: prevents re-approving rejected/approved showcase items, requires JSON Content-Type, allow-lists media MIME, and avoids immutable caching for showcase/*', async () => {
    let mediaPostCount = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/members/${STAFF_ID}`)) {
        return new Response(
          JSON.stringify({ user: { id: STAFF_ID, username: 'staff' }, roles: [ROLE_IDS.staff] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/channels/${R5_HUB.channels.media}/messages`) && init?.method === 'POST') {
        mediaPostCount += 1;
        return new Response(JSON.stringify({ id: '900000000000000001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const app = createApp({
      hubConfig: R5_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => BASE_NOW,
    });

    const staffSess = await createSession(testEnv.DB, {
      userId: STAFF_ID,
      role: 'staff',
      pepper: PEPPER,
      nowSeconds: BASE_NOW,
    });

    // Seed two pending showcase items + one R2 object with a hostile contentType metadata value
    const r2Key = 'showcase/0123456789abcdef0123456789abcdef.webp';
    await testEnv.MEDIA.put(r2Key, makeMinimalWebp(), {
      httpMetadata: { contentType: 'text/html' },
    });

    await testEnv.DB.batch([
      testEnv.DB.prepare(
        `INSERT INTO showcase (id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at)
           VALUES (1, ?1, 'image', ?2, 'image/webp', 30, NULL, 'Screenshot 1', 'pending', ?3)`,
      ).bind(MEMBER_ID, r2Key, BASE_NOW),
      testEnv.DB.prepare(
        `INSERT INTO showcase (id, author_id, kind, r2_key, content_type, size_bytes, url, caption, status, created_at)
           VALUES (2, ?1, 'clip', NULL, NULL, 0, 'https://youtu.be/dQw4w9WgXcQ', 'Clip 2', 'pending', ?2)`,
      ).bind(MEMBER_ID, BASE_NOW),
    ]);

    // Non-JSON Content-Type rejected on PATCH /api/staff/showcase/:id (SR5-02)
    const badCtRes = await app.request(
      `${SITE_ORIGIN}/api/staff/showcase/1`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'text/plain',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'approved' }),
      },
      makeEnv(),
    );
    expect(badCtRes.status).toBe(400);

    // Approve item #1 once -> succeeds and posts once
    const approve1 = await app.request(
      `${SITE_ORIGIN}/api/staff/showcase/1`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'approved' }),
      },
      makeEnv(),
    );
    expect(approve1.status).toBe(200);
    expect(mediaPostCount).toBe(1);

    // Re-approving item #1 -> blocked with 400 (no duplicate Discord post) (SR5-02)
    const reapprove1 = await app.request(
      `${SITE_ORIGIN}/api/staff/showcase/1`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'approved' }),
      },
      makeEnv(),
    );
    expect(reapprove1.status).toBe(400);
    expect(mediaPostCount).toBe(1);

    // Reject item #2, then attempt to re-approve -> blocked with 400 (SR5-02)
    const reject2 = await app.request(
      `${SITE_ORIGIN}/api/staff/showcase/2`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'rejected' }),
      },
      makeEnv(),
    );
    expect(reject2.status).toBe(200);

    const approveRejected2 = await app.request(
      `${SITE_ORIGIN}/api/staff/showcase/2`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
        body: JSON.stringify({ status: 'approved' }),
      },
      makeEnv(),
    );
    expect(approveRejected2.status).toBe(400);

    // SR5-03: GET /api/media/showcase/* coerces hostile R2 contentType ('text/html') to 'image/webp'
    // and uses 5-min non-immutable Cache-Control so reported/deleted uploads expire promptly
    const mediaRes = await app.request(`${SITE_ORIGIN}/api/media/${r2Key}`, {}, makeEnv());
    expect(mediaRes.status).toBe(200);
    expect(mediaRes.headers.get('content-type')).toBe('image/webp');
    expect(mediaRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mediaRes.headers.get('cache-control')).toBe('public, max-age=300, s-maxage=300');
  });

  it('SR5-04: constrains playlistEmbedUrl strictly to open.spotify.com/embed/ and www.youtube-nocookie.com/embed/', () => {
    expect(
      isAllowedPlaylistEmbedUrl('https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M'),
    ).toBe(true);
    expect(isAllowedPlaylistEmbedUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe(
      true,
    );
    expect(isAllowedPlaylistEmbedUrl('https://evil.example/embed/track/12345678')).toBe(false);
    expect(isAllowedPlaylistEmbedUrl('https://open.spotify.com/track/37i9dQZF1DXcBWIGoYBM5M')).toBe(
      false,
    );
    expect(isAllowedPlaylistEmbedUrl('javascript:alert(1)')).toBe(false);

    expect(
      SongsListResponseSchema.safeParse({
        month: '2026-12',
        playlistUrl: null,
        playlistEmbedUrl: 'https://evil.example/embed/12345678',
        songs: [],
      }).success,
    ).toBe(false);
  });

  it('SR5-05: skips midnight birthday greeting and D1 dedup writes while read_only_mode is active', async () => {
    await testEnv.DB.prepare(
      'INSERT INTO birthdays (user_id, day, month, public) VALUES (?1, 6, 12, 1)',
    )
      .bind(MEMBER_ID)
      .run();
    await writeBooleanFlag(testEnv.DB, 'read_only_mode', true, OWNER_ID, BASE_NOW);

    const discordFetchSpy = vi.fn<typeof fetch>();
    const greeted = await sendDailyBirthdayGreeting({
      db: testEnv.DB,
      config: R5_HUB,
      env: makeEnv(),
      appVersion: '0.1.0-test',
      nowSeconds: BASE_NOW,
      fetchFn: discordFetchSpy,
    });

    expect(greeted).toBe(0);
    expect(discordFetchSpy).not.toHaveBeenCalled();

    const dedupRow = await testEnv.DB.prepare(
      "SELECT key FROM cache_entries WHERE key LIKE 'birthdays:greeted:%'",
    ).first<{ key: string }>();
    expect(dedupRow).toBeNull();
  });
});
