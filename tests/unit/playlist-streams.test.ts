import { describe, expect, it } from 'vitest';
import {
  parseAllowedSongUrl,
  parseAllowedStreamUrl,
  parseLanyardStream,
} from '@barudak-waluh/shared';

describe('Playlist & Live stream shared helpers (TB-028 / BW-26, BW-27)', () => {
  it('allows only HTTPS Spotify and YouTube URLs for community playlist songs', () => {
    expect(parseAllowedSongUrl('https://open.spotify.com/track/abc123')).toEqual({
      url: 'https://open.spotify.com/track/abc123',
      provider: 'spotify',
    });
    expect(parseAllowedSongUrl('https://music.youtube.com/watch?v=xyz')).toEqual({
      url: 'https://music.youtube.com/watch?v=xyz',
      provider: 'youtube',
    });
    expect(parseAllowedSongUrl('https://youtu.be/xyz')).toEqual({
      url: 'https://youtu.be/xyz',
      provider: 'youtube',
    });
    expect(parseAllowedSongUrl('http://open.spotify.com/track/abc')).toBeNull();
    expect(parseAllowedSongUrl('https://soundcloud.com/artist/track')).toBeNull();
    expect(parseAllowedSongUrl('javascript:alert(1)')).toBeNull();
  });

  it('allows only HTTPS Twitch and YouTube URLs for Live stream badges', () => {
    expect(parseAllowedStreamUrl('https://www.twitch.tv/streamer')).toEqual({
      url: 'https://www.twitch.tv/streamer',
      provider: 'twitch',
    });
    expect(parseAllowedStreamUrl('https://www.youtube.com/watch?v=live1')).toEqual({
      url: 'https://www.youtube.com/watch?v=live1',
      provider: 'youtube',
    });
    expect(parseAllowedStreamUrl('https://kick.com/streamer')).toBeNull();
    expect(parseAllowedStreamUrl('http://twitch.tv/streamer')).toBeNull();
  });

  it('parses active type=1 streaming activities from Lanyard and rejects bots or non-allowlisted hosts', () => {
    const valid = parseLanyardStream({
      success: true,
      data: {
        discord_user: { id: '200000000000001001', username: 'ayu', bot: false },
        activities: [
          { type: 0, name: 'Valorant' },
          {
            type: 1,
            name: 'Twitch',
            details: 'Ranked push @everyone',
            url: 'https://www.twitch.tv/ayu',
          },
        ],
      },
    });
    expect(valid).toEqual({
      title: 'Twitch',
      details: 'Ranked push [mention]',
      url: 'https://www.twitch.tv/ayu',
      provider: 'twitch',
    });

    // Bot user rejected
    expect(
      parseLanyardStream({
        success: true,
        data: {
          discord_user: { id: '200000000000001002', bot: true },
          activities: [{ type: 1, name: 'Twitch', url: 'https://www.twitch.tv/bot' }],
        },
      }),
    ).toBeNull();

    // Non-Twitch/YouTube stream URL rejected
    expect(
      parseLanyardStream({
        success: true,
        data: {
          discord_user: { id: '200000000000001003', bot: false },
          activities: [{ type: 1, name: 'Other', url: 'https://evil.example/stream' }],
        },
      }),
    ).toBeNull();
  });
});
