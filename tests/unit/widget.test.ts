import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareSnowflakes,
  isHiddenBot,
  normalizeMemberName,
  transformWidgetSnapshot,
} from '@barudak-waluh/shared';

const HIDDEN_BOTS = [
  'Arcane',
  'CIEL',
  'Discortics',
  'Dyno',
  'FlaviBot',
  'Jockie Music',
  'Jockie Music (1)',
  'Jockie Music (2)',
  'Jockie Music (3)',
  'Koya',
  'Make it a Quote',
  'OwO',
  'ProBot',
];

describe('Discord widget parser and bot filtering (T-007 / A1)', () => {
  it('normalizes member names ignoring case, spaces, emoji, and symbols', () => {
    expect(normalizeMemberName('  🤖 ProBot ✨ ')).toBe('probot');
    expect(normalizeMemberName('Jockie Music (1)')).toBe('jockiemusic1');
    expect(normalizeMemberName('Discortics™')).toBe('discortics');
    expect(normalizeMemberName('ProBot℠')).toBe('probot');
    expect(isHiddenBot('✨ ProBot ✨', HIDDEN_BOTS)).toBe(true);
    expect(isHiddenBot('Discortics™', HIDDEN_BOTS)).toBe(true);
    expect(isHiddenBot('jockie-music (2)', HIDDEN_BOTS)).toBe(true);
    expect(isHiddenBot('Raka', HIDDEN_BOTS)).toBe(false);
  });

  it('compares Discord snowflake strings without numeric precision loss', () => {
    expect(compareSnowflakes('1542413934403915876', '1542413934403915877')).toBeLessThan(0);
    expect(compareSnowflakes('99999999999999999', '100000000000000000')).toBeLessThan(0);
    expect(compareSnowflakes('1542413934403915876', '1542413934403915876')).toBe(0);
  });

  it('filters hidden bots from counts, member list, and voice channels and sorts channels', () => {
    const rawWidget = {
      id: '1542413934403915876',
      name: 'barudak waluh',
      instant_invite: 'https://discord.gg/HnkvEJ7T9c',
      presence_count: 5,
      channels: [
        { id: '1542413934403915902', name: 'WALUH', position: 1 },
        { id: '1542413934403915900', name: 'Join to Create', position: 0 },
        { id: '1542413934403915901', name: 'Support Room', position: 1 },
      ],
      members: [
        {
          id: '1',
          username: 'ProBot',
          status: 'online',
          avatar_url: 'https://cdn.discordapp.com/widget-avatars/bot.png',
          channel_id: '1542413934403915901',
        },
        {
          id: '2',
          username: 'Jockie Music (1)',
          status: 'online',
          avatar_url: 'https://cdn.discordapp.com/widget-avatars/bot2.png',
        },
        {
          id: '5',
          username: 'Discortics™',
          status: 'online',
          avatar_url: 'https://cdn.discordapp.com/widget-avatars/discortics.png',
        },
        {
          id: '3',
          username: 'Nadia',
          status: 'online',
          avatar_url: 'https://cdn.discordapp.com/widget-avatars/nadia.png',
          channel_id: '1542413934403915901',
          game: { name: 'VALORANT' },
        },
        {
          id: '4',
          username: 'Bima',
          status: 'idle',
          avatar_url: 'https://evil.example/tracker.png',
        },
      ],
    };

    const snapshot = transformWidgetSnapshot(
      rawWidget,
      HIDDEN_BOTS,
      new Date('2026-12-02T07:00:00.000Z'),
    );

    expect(snapshot.onlineHumans).toBe(2);
    expect(snapshot.members.map((m) => m.name)).toEqual(['Nadia', 'Bima']);
    expect(snapshot.members[0]?.gameName).toBe('VALORANT');
    expect(snapshot.members[0]?.avatarUrl).toBe(
      'https://cdn.discordapp.com/widget-avatars/nadia.png',
    );
    // Untrusted non-Discord avatar URL must be dropped.
    expect(snapshot.members[1]?.avatarUrl).toBeNull();

    // Voice channels sorted by position asc, then older snowflake id asc.
    expect(snapshot.voiceChannels.map((ch) => ch.name)).toEqual([
      'Join to Create',
      'Support Room',
      'WALUH',
    ]);
    // Bot in Support Room must be excluded; only Nadia remains.
    expect(snapshot.voiceChannels[1]?.members.map((m) => m.name)).toEqual(['Nadia']);
  });

  it('rejects malformed Discord widget payloads via Zod', () => {
    expect(() => transformWidgetSnapshot({ invalid: true }, HIDDEN_BOTS, new Date())).toThrow();
  });

  it('keeps StatusPanel island free of inline styles and dangerouslySetInnerHTML', () => {
    const islandPath = join(process.cwd(), 'apps/web/src/islands/StatusPanel.tsx');
    expect(existsSync(islandPath)).toBe(true);
    const source = readFileSync(islandPath, 'utf8');
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(source).not.toContain('innerHTML');
    expect(source).not.toMatch(/\sstyle=/);
  });
});
