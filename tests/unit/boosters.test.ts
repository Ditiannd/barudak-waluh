import { describe, expect, it } from 'vitest';
import { transformBoosters, type DiscordBoosterMember } from '@barudak-waluh/shared';

const OPTED_IN_A = '200000000000008001';
const OPTED_IN_B = '200000000000008002';
const NOT_OPTED_IN = '200000000000008003';
const BOT_ID = '200000000000008004';
const HIDDEN_BOT_ID = '200000000000008005';

function member(
  id: string,
  username: string,
  premiumSince: string | null,
  extra: Partial<DiscordBoosterMember> = {},
): DiscordBoosterMember {
  return { user: { id, username }, premium_since: premiumSince, ...extra };
}

describe('Booster wall transform (TB-026 / BW-30)', () => {
  const optedInUserIds = new Set([OPTED_IN_A, OPTED_IN_B, BOT_ID, HIDDEN_BOT_ID]);

  it('lists only opted-in, currently boosting humans, oldest first, and hides all bots', () => {
    const items = transformBoosters(
      [
        member(OPTED_IN_B, 'bee', '2026-11-20T10:00:00.000Z'),
        member(OPTED_IN_A, 'ayu', '2026-10-01T10:00:00.000Z', { nick: 'Ayu Nick' }),
        member(NOT_OPTED_IN, 'nope', '2026-09-01T10:00:00.000Z'),
        member(BOT_ID, 'robot', '2026-08-01T10:00:00.000Z', {
          user: { id: BOT_ID, username: 'robot', bot: true },
        }),
        member(HIDDEN_BOT_ID, 'Jockie Music', '2026-08-02T10:00:00.000Z'),
        member('200000000000008006', 'stopped', null),
      ],
      { optedInUserIds, hiddenMembers: ['Jockie Music'] },
    );

    expect(items.map((i) => i.userId)).toEqual([OPTED_IN_A, OPTED_IN_B]);
    expect(items[0]?.displayName).toBe('Ayu Nick');
    expect(items[0]?.boostingSince).toBe('2026-10-01T10:00:00.000Z');
  });

  it('ignores unparseable boost dates and respects the item limit', () => {
    const items = transformBoosters(
      [
        member(OPTED_IN_A, 'ayu', 'not-a-date'),
        member(OPTED_IN_B, 'bee', '2026-11-20T10:00:00.000Z'),
      ],
      { optedInUserIds, hiddenMembers: [], limit: 1 },
    );
    expect(items.map((i) => i.userId)).toEqual([OPTED_IN_B]);
  });
});
