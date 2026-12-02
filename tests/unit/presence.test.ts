import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDetectableIconMap,
  matchLanyardUserId,
  normalizeGameKey,
  parseLanyardSong,
  resolveGameIconUrl,
  sanitizeGameIconUrl,
} from '@barudak-waluh/shared';
import {
  DETECTABLE_CACHE_TTL_MS,
  fetchDetectableGameIcons,
  fetchLanyardSongs,
  resetDetectableIconCache,
} from '../../apps/web/src/lib/presence-client';

describe('game icons and Lanyard presence (T-020 / B1, B2)', () => {
  beforeEach(() => {
    resetDetectableIconCache();
  });

  it('normalizes game titles, builds detectable icon maps, prioritizes manual overrides, and rejects unsafe URLs', () => {
    expect(normalizeGameKey('VALORANT!')).toBe('valorant');
    expect(normalizeGameKey('Counter-Strike 2')).toBe('counter strike 2');

    const detectableMap = buildDetectableIconMap([
      {
        id: '100000000000000001',
        name: 'VALORANT',
        aliases: ['Valo'],
        icon: 'valo_icon_hash_01',
      },
      {
        id: '100000000000000002',
        name: 'No Icon Game',
        icon: null,
      },
    ]);

    expect(resolveGameIconUrl('valorant', { detectableMap })).toBe(
      'https://cdn.discordapp.com/app-icons/100000000000000001/valo_icon_hash_01.png?size=64',
    );
    expect(resolveGameIconUrl('Valo', { detectableMap })).toBe(
      'https://cdn.discordapp.com/app-icons/100000000000000001/valo_icon_hash_01.png?size=64',
    );
    expect(resolveGameIconUrl('Unknown Game', { detectableMap })).toBeNull();

    // Manual override wins over detectable list
    expect(
      resolveGameIconUrl('VALORANT', {
        detectableMap,
        manualOverrides: { valorant: '/icons/valorant.png' },
      }),
    ).toBe('/icons/valorant.png');

    // Untrusted override hosts or traversal paths are rejected cleanly
    expect(sanitizeGameIconUrl('https://evil.example/icon.png')).toBeNull();
    expect(sanitizeGameIconUrl('/icons/../secret.png')).toBeNull();
    expect(sanitizeGameIconUrl('javascript:alert(1)')).toBeNull();
  });

  it('caches detectable game icons in memory for 24 hours and degrades gracefully on upstream failure', async () => {
    let now = 1_700_000_000_000;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify([{ id: '100000000000000010', name: 'Minecraft', icon: 'mc_icon_hash_01' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const first = await fetchDetectableGameIcons({ fetchFn: fetchMock, nowMs: () => now });
    expect(first.get('minecraft')).toContain('/app-icons/100000000000000010/mc_icon_hash_01.png');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 24 h TTL -> served from memory cache with zero additional fetches
    now += DETECTABLE_CACHE_TTL_MS - 1_000;
    const cached = await fetchDetectableGameIcons({ fetchFn: fetchMock, nowMs: () => now });
    expect(cached.get('minecraft')).toBe(first.get('minecraft'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 24 h TTL + upstream failure -> gracefully keeps previous map without throwing
    now += 2_000;
    fetchMock.mockResolvedValueOnce(new Response('outage', { status: 503 }));
    const fallback = await fetchDetectableGameIcons({ fetchFn: fetchMock, nowMs: () => now });
    expect(fallback.get('minecraft')).toBe(first.get('minecraft'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('parses Lanyard Spotify responses, matches opt-in users only, and skips network when empty', async () => {
    expect(
      parseLanyardSong({
        success: true,
        data: {
          listening_to_spotify: true,
          spotify: { song: 'Night Changes', artist: 'One Direction' },
        },
      }),
    ).toEqual({ title: 'Night Changes', artist: 'One Direction' });

    expect(
      parseLanyardSong({
        success: true,
        data: { listening_to_spotify: false, spotify: null },
      }),
    ).toBeNull();
    expect(parseLanyardSong({ invalid: true })).toBeNull();

    const optIn = { 'Member One': '100000000000000101' };
    expect(matchLanyardUserId('member_one', optIn)).toBe('100000000000000101');
    expect(matchLanyardUserId('Other Person', optIn)).toBeNull();

    // Empty opt-in map makes zero network calls
    const emptyFetch = vi.fn<typeof fetch>();
    const emptySongs = await fetchLanyardSongs({}, { fetchFn: emptyFetch });
    expect(emptySongs.size).toBe(0);
    expect(emptyFetch).not.toHaveBeenCalled();

    // Active opt-in fetch parses songs and tolerates per-user failures
    const lanyardFetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/100000000000000101')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              listening_to_spotify: true,
              spotify: { song: 'Hati-Hati di Jalan', artist: 'Tulus' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const songs = await fetchLanyardSongs(
      { 'Member One': '100000000000000101', 'Member Two': '100000000000000102' },
      { fetchFn: lanyardFetch },
    );
    expect(songs.size).toBe(1);
    expect(songs.get('100000000000000101')).toEqual({
      title: 'Hati-Hati di Jalan',
      artist: 'Tulus',
    });
  });
});
