import { describe, expect, it } from 'vitest';
import hubConfig from '../../hub.config';
import { SERVER_SPACE_FILTERS, filterServerSpaces } from '../../apps/web/src/lib/server-spaces';

describe('Isi server cards config and category filter (TB-002 / BW-02)', () => {
  const cards = hubConfig.serverSpaces ?? [];

  it('defines all six Barudak Waluh channel-group cards in hub.config.ts', () => {
    expect(cards).toHaveLength(6);
    expect(cards.map((c) => c.id)).toEqual([
      'chat',
      'voiceRooms',
      'arcade',
      'music',
      'info',
      'help',
    ]);
    expect(SERVER_SPACE_FILTERS).toEqual(['all', 'chat', 'voice', 'game', 'info', 'help']);
  });

  it('filters cards accurately per category chip and preserves order', () => {
    expect(filterServerSpaces(cards, 'all')).toHaveLength(6);
    expect(filterServerSpaces(cards, 'chat').map((c) => c.id)).toEqual(['chat']);
    expect(filterServerSpaces(cards, 'voice').map((c) => c.id)).toEqual(['voiceRooms', 'music']);
    expect(filterServerSpaces(cards, 'game').map((c) => c.id)).toEqual(['arcade']);
    expect(filterServerSpaces(cards, 'info').map((c) => c.id)).toEqual(['info']);
    expect(filterServerSpaces(cards, 'help').map((c) => c.id)).toEqual(['help']);
  });
});
