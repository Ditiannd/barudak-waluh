import { describe, expect, it } from 'vitest';
import {
  computePeekLengthBucket,
  sanitizePeekText,
  transformPeekMessages,
} from '@barudak-waluh/shared';

const BASE_NOW = 1_764_810_000; // Unix seconds

function isoAt(offsetSeconds: number): string {
  return new Date((BASE_NOW + offsetSeconds) * 1000).toISOString();
}

describe('Intip obrolan shared filter & privacy guarantees (TB-005 / BW-05)', () => {
  it('emits zero message text, author names, or avatars when no members opted in', () => {
    const raw = [
      {
        id: '100000000000001001',
        content: 'RAHASIA_PESAN_SATU yang tidak boleh muncul di JSON',
        timestamp: isoAt(-120),
        edited_timestamp: null,
        author: {
          id: '200000000000001001',
          username: 'rahasia_user_satu',
          global_name: 'Nama Rahasia Satu',
          avatar: 'deadbeef1234',
        },
        attachments: [
          {
            id: '300000000000001001',
            url: 'https://cdn.discordapp.com/attachments/1/2/photo.png',
            filename: 'photo.png',
            content_type: 'image/png',
          },
        ],
      },
      {
        id: '100000000000001002',
        content: 'Pesan kedua panjang sekali '.repeat(6),
        timestamp: isoAt(-180),
        edited_timestamp: null,
        author: {
          id: '200000000000001002',
          username: 'rahasia_user_dua',
          global_name: 'Nama Rahasia Dua',
          avatar: null,
        },
        attachments: [],
      },
    ];

    const result = transformPeekMessages(raw, {
      optedInUserIds: new Set(),
      hiddenMembers: ['Arcane'],
      nowSeconds: BASE_NOW,
    });

    expect(result.bubbles).toHaveLength(2);
    expect(result.recentCount10m).toBe(2);
    expect(result.bubbles.every((b) => b.kind === 'blurred')).toBe(true);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('RAHASIA_PESAN_SATU');
    expect(serialized).not.toContain('Pesan kedua');
    expect(serialized).not.toContain('Nama Rahasia');
    expect(serialized).not.toContain('deadbeef1234');
    expect(serialized).not.toContain('photo.png');
  });

  it('enforces the strict 60 s delay, excludes bots, and strips mentions/links/attachments for opted-in members', () => {
    const optedIn = new Set(['200000000000001010']);
    const raw = [
      {
        id: '100000000000001011',
        content: 'Terlalu baru (30 detik lalu)',
        timestamp: isoAt(-30),
        edited_timestamp: null,
        author: {
          id: '200000000000001010',
          username: 'nanda',
          global_name: 'Nanda',
          avatar: null,
        },
        attachments: [],
      },
      {
        id: '100000000000001012',
        content: 'Bot spam message',
        timestamp: isoAt(-90),
        edited_timestamp: null,
        author: {
          id: '200000000000001099',
          username: 'Arcane',
          global_name: 'Arcane',
          avatar: null,
          bot: true,
        },
        attachments: [],
      },
      {
        id: '100000000000001013',
        content:
          'Halo @everyone <@200000000000001001> cek https://evil.example dan discord.gg/abc yuk mabar!',
        timestamp: isoAt(-90),
        edited_timestamp: null,
        author: {
          id: '200000000000001010',
          username: 'nanda',
          global_name: 'Nanda',
          avatar: 'a1b2c3',
        },
        attachments: [
          {
            id: '300000000000001013',
            url: 'https://cdn.discordapp.com/attachments/1/2/clip.png',
            filename: 'clip.png',
            content_type: 'image/png',
          },
        ],
      },
      {
        id: '100000000000001014',
        content: 'Pesan lama 20 menit lalu',
        timestamp: isoAt(-1200),
        edited_timestamp: null,
        author: {
          id: '200000000000001020',
          username: 'other_member',
          global_name: 'Other',
          avatar: null,
        },
        attachments: [],
      },
    ];

    const result = transformPeekMessages(raw, {
      optedInUserIds: optedIn,
      hiddenMembers: ['Arcane'],
      nowSeconds: BASE_NOW,
    });

    // Only the 90s-old message falls inside the 10-minute recent window (30s is too new, 1200s is older than 10m).
    expect(result.recentCount10m).toBe(1);
    expect(result.bubbles).toHaveLength(2);

    // Chronological order: older (1200s ago, blurred) first, newer (90s ago, readable) second.
    expect(result.bubbles[0]?.kind).toBe('blurred');
    expect(result.bubbles[1]?.kind).toBe('readable');
    if (result.bubbles[1]?.kind === 'readable') {
      expect(result.bubbles[1].authorName).toBe('Nanda');
      expect(result.bubbles[1].text).toBe('Halo cek dan yuk mabar!');
      expect(result.bubbles[1].text).not.toContain('https://');
      expect(result.bubbles[1].text).not.toContain('discord.gg');
      expect(result.bubbles[1].text).not.toContain('@everyone');
    }
    expect(JSON.stringify(result)).not.toContain('clip.png');
  });

  it('buckets lengths coarsely and strips control/bidi characters in sanitizePeekText', () => {
    expect(computePeekLengthBucket('hai')).toBe('short');
    expect(computePeekLengthBucket('a'.repeat(60))).toBe('medium');
    expect(computePeekLengthBucket('a'.repeat(130))).toBe('long');

    const cleaned = sanitizePeekText(
      'Halo\u0000\u202E [klik](https://evil.example) <#123456789012345678>',
    );
    expect(cleaned).toBe('Halo klik');
  });
});
