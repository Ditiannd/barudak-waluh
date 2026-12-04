import { describe, expect, it } from 'vitest';
import {
  FAVOURITE_GAME_MAX_CHARS,
  MEMBER_CARD_HEIGHT,
  MEMBER_CARD_WIDTH,
  buildMemberCardFilename,
  sanitizeCardField,
} from '../../apps/web/src/lib/member-card';

describe('Shareable member card helpers (TB-029 / BW-29)', () => {
  it('fixes canvas dimensions at 1080x1350 per BARUDAK-WALUH.md §7', () => {
    expect(MEMBER_CARD_WIDTH).toBe(1080);
    expect(MEMBER_CARD_HEIGHT).toBe(1350);
    expect(FAVOURITE_GAME_MAX_CHARS).toBe(40);
  });

  it('sanitizes control/bidi characters and bounds field length', () => {
    expect(sanitizeCardField('  VALORANT\u0000\u202E  ', 40)).toBe('VALORANT');
    const longGame = 'A'.repeat(60);
    const bounded = sanitizeCardField(longGame, 40);
    expect(bounded.length).toBeLessThanOrEqual(40);
    expect(bounded.endsWith('…')).toBe(true);
  });

  it('builds safe ASCII PNG download filenames', () => {
    expect(buildMemberCardFilename('Nanda Waluh!')).toBe('barudak-waluh-nanda-waluh.png');
    expect(buildMemberCardFilename('!!!')).toBe('barudak-waluh-card.png');
  });
});
