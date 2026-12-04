import { describe, expect, it } from 'vitest';
import {
  buildGiveawayDiscordComponents,
  cryptoRandomInt,
  drawCryptographicWinners,
} from '@barudak-waluh/shared';

describe('Giveaways cryptographic draw & Discord buttons (TB-021 / BW-24)', () => {
  it('draws unique winners without duplicates using cryptoRandomInt', () => {
    const entrants = [
      '200000000000000001',
      '200000000000000002',
      '200000000000000003',
      '200000000000000002', // duplicate must be ignored
    ];
    const winners = drawCryptographicWinners(entrants, 2);
    expect(winners).toHaveLength(2);
    expect(new Set(winners).size).toBe(2);
    for (const w of winners) {
      expect(entrants).toContain(w);
    }

    // Never returns more winners than unique entrants
    expect(drawCryptographicWinners(entrants, 5)).toHaveLength(3);
    expect(drawCryptographicWinners([], 2)).toEqual([]);

    // cryptoRandomInt stays inside [0, max)
    for (let i = 0; i < 20; i++) {
      const r = cryptoRandomInt(7);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(7);
    }
  });

  it('builds Enter button for giveaways and per-option Vote buttons for polls', () => {
    const gwRows = buildGiveawayDiscordComponents(11, 'giveaway');
    expect(gwRows[0]?.components[0]?.custom_id).toBe('giveaway:enter:11');

    const pollRows = buildGiveawayDiscordComponents(12, 'poll', ['Valorant', 'Minecraft']);
    expect(pollRows[0]?.components).toHaveLength(2);
    expect(pollRows[0]?.components[0]?.custom_id).toBe('poll:vote:12:0');
    expect(pollRows[0]?.components[1]?.custom_id).toBe('poll:vote:12:1');
  });
});
