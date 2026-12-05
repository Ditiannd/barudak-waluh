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
const PEPPER = 'synthetic_session_pepper_for_tb028_playlist';
const BOT_TOKEN = 'synthetic_bot_token_for_tb028_playlist';
const NOW = Math.floor(Date.parse('2026-12-05T09:00:00Z') / 1000);

const ROLE_IDS = {
  owner: '100000000000000901',
  staff: '100000000000000902',
  customer: '100000000000000903',
  serverBot: '100000000000000904',
  memberOfTheWeek: '100000000000000905',
};

const STAFF_ID = '200000000000009101';
const MEMBER_A_ID = '200000000000009102';
const MEMBER_B_ID = '200000000000009103';

const COMMUNITY_HUB = {
  ...hubConfig,
  discord: { ...hubConfig.discord, roleIds: ROLE_IDS },
  channels: {
    ...hubConfig.channels,
    lfg: '100000000000000978',
    ideas: '100000000000000979',
    birthdays: '100000000000000980',
    giveaways: '100000000000000981',
  },
  presence: {
    lanyardUsers: {
      Ayu: MEMBER_A_ID,
      Budi: MEMBER_B_ID,
    },
  },
  modules: { ...hubConfig.modules, live: true, community: true },
};

describe('Community playlist & Live stream badge routes (TB-028 / BW-26, BW-27)', () => {
  beforeEach(async () => {
    await reset();
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it('enforces 1/day Spotify/YouTube song suggestions, voting, staff removal, export/delete, and double-consent Lanyard live streams', async () => {
    let lanyardCalls = 0;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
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
            user: { id: MEMBER_A_ID, username: 'ayu' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/members/${MEMBER_B_ID}`)) {
        return new Response(
          JSON.stringify({
            user: { id: MEMBER_B_ID, username: 'budi' },
            roles: [ROLE_IDS.customer],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`api.lanyard.rest/v1/users/${MEMBER_A_ID}`)) {
        lanyardCalls += 1;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              discord_user: { id: MEMBER_A_ID, username: 'ayu', bot: false },
              activities: [
                {
                  type: 1,
                  name: 'Twitch',
                  details: 'Mabar santai',
                  url: 'https://www.twitch.tv/ayu',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`api.lanyard.rest/v1/users/${MEMBER_B_ID}`)) {
        lanyardCalls += 1;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              discord_user: { id: MEMBER_B_ID, username: 'budi', bot: false },
              activities: [
                {
                  type: 1,
                  name: 'YouTube',
                  details: 'Live',
                  url: 'https://www.youtube.com/watch?v=budi',
                },
              ],
            },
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
    };
    const app = createApp({
      hubConfig: COMMUNITY_HUB,
      fetchFn: mockFetch,
      sleepFn: async () => {},
      nowSeconds: () => NOW,
    });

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

    // 1. Rejects non-Spotify/YouTube link (400)
    const badSong = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
        body: JSON.stringify({
          title: 'Track',
          artist: 'Artist',
          url: 'https://soundcloud.com/a/b',
        }),
      }),
      workerEnv,
    );
    expect(badSong.status).toBe(400);

    // 2. Member A suggests a valid Spotify track -> 201 with 1 auto-vote; 2nd same-day -> 429
    const songRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          title: 'Lofi Beats',
          artist: 'Waluh Band',
          url: 'https://open.spotify.com/track/123456',
        }),
      }),
      workerEnv,
    );
    expect(songRes.status).toBe(201);
    const created = (await songRes.json()) as { song: { id: number; voteCount: number } };
    expect(created.song.voteCount).toBe(1);

    const secondSameDay = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({
          title: 'Second Track',
          artist: 'Waluh Band',
          url: 'https://youtu.be/abcdef',
        }),
      }),
      workerEnv,
    );
    expect(secondSameDay.status).toBe(429);

    // 3. Member B votes -> voteCount=2; Member B cannot delete Member A's song (403)
    const voteRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs/${created.song.id}/vote`, {
        method: 'POST',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(voteRes.status).toBe(200);
    expect(((await voteRes.json()) as { song: { voteCount: number } }).song.voteCount).toBe(2);

    const bDelete = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs/${created.song.id}`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${sessB.sessionId}`,
          'X-CSRF-Token': sessB.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(bDelete.status).toBe(403);

    // 4. GET /api/songs exposes canonical Spotify embed URL when Owner sets flags.playlist_url
    await testEnv.DB.prepare(
      `INSERT INTO flags (key, value, updated_by, updated_at)
       VALUES ('playlist_url', 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', ?1, ?2)`,
    )
      .bind(STAFF_ID, NOW)
      .run();
    const songsListRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/songs`), workerEnv);
    expect(songsListRes.status).toBe(200);
    const songsListBody = (await songsListRes.json()) as {
      playlistUrl: string | null;
      playlistEmbedUrl: string | null;
    };
    expect(songsListBody.playlistEmbedUrl).toBe(
      'https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M',
    );

    // 4b. GET /api/me/export includes Member A's song
    const exportRes = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/me/export`, {
        headers: { Cookie: `__Host-session=${sessA.sessionId}` },
      }),
      workerEnv,
    );
    expect(exportRes.status).toBe(200);
    expect(((await exportRes.json()) as { songs: unknown[] }).songs).toHaveLength(1);

    // 5. Staff removes Member A's song -> 200 + audit_log
    const staffDel = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/songs/${created.song.id}`, {
        method: 'DELETE',
        headers: {
          Origin: SITE_ORIGIN,
          Cookie: `__Host-session=${staffSess.sessionId}`,
          'X-CSRF-Token': staffSess.csrfToken,
        },
      }),
      workerEnv,
    );
    expect(staffDel.status).toBe(200);
    const audit = await testEnv.DB.prepare(
      "SELECT action FROM audit_log WHERE action = 'song_removed_by_staff'",
    ).first<{ action: string }>();
    expect(audit?.action).toBe('song_removed_by_staff');

    // 6. Live stream badge requires BOTH song_and_game AND live_badge consents
    // Grant BOTH to Member A, only song_and_game to Member B
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'song_and_game', ?2)",
      ).bind(MEMBER_A_ID, NOW),
      testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'live_badge', ?2)",
      ).bind(MEMBER_A_ID, NOW),
      testEnv.DB.prepare(
        "INSERT INTO consents (user_id, scope, granted_at) VALUES (?1, 'song_and_game', ?2)",
      ).bind(MEMBER_B_ID, NOW),
    ]);

    const streamsRes = await app.fetch(new Request(`${SITE_ORIGIN}/api/live/streams`), workerEnv);
    expect(streamsRes.status).toBe(200);
    expect(streamsRes.headers.get('Cache-Control')).toBe('public, s-maxage=60');
    const streamsBody = (await streamsRes.json()) as {
      streams: Array<{ userId: string; url: string; provider: string }>;
    };
    expect(streamsBody.streams).toHaveLength(1);
    expect(streamsBody.streams[0]).toMatchObject({
      userId: MEMBER_A_ID,
      url: 'https://www.twitch.tv/ayu',
      provider: 'twitch',
    });
    expect(lanyardCalls).toBe(1);

    // Revoking live_badge invalidates cache immediately
    const revoke = await app.fetch(
      new Request(`${SITE_ORIGIN}/api/consent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE_ORIGIN,
          'Sec-Fetch-Site': 'same-origin',
          Cookie: `__Host-session=${sessA.sessionId}`,
          'X-CSRF-Token': sessA.csrfToken,
        },
        body: JSON.stringify({ scope: 'live_badge', granted: false }),
      }),
      workerEnv,
    );
    expect(revoke.status).toBe(200);

    const afterRevoke = (await (
      await app.fetch(new Request(`${SITE_ORIGIN}/api/live/streams`), workerEnv)
    ).json()) as { streams: unknown[] };
    expect(afterRevoke.streams).toHaveLength(0);
  });
});
