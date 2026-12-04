import { describe, expect, it } from 'vitest';
import { getMotwWeekInfo, pickMotwWinner } from '@barudak-waluh/shared';

describe('Member of the week pure logic (TB-020 / BW-21)', () => {
  it('computes Monday week key in Asia/Jakarta and opens Mon-Sat while closing Sunday', () => {
    // Friday 2026-12-04 12:00 Asia/Jakarta (05:00 UTC) -> Monday 2026-11-30
    const fridayUnix = Math.floor(Date.parse('2026-12-04T05:00:00Z') / 1000);
    expect(getMotwWeekInfo(fridayUnix, 'Asia/Jakarta')).toEqual({
      week: '2026-11-30',
      votingOpen: true,
      weekday: 5,
    });

    // Sunday 2026-12-06 20:00 Asia/Jakarta (13:00 UTC) -> same Monday 2026-11-30, voting closed
    const sundayUnix = Math.floor(Date.parse('2026-12-06T13:00:00Z') / 1000);
    expect(getMotwWeekInfo(sundayUnix, 'Asia/Jakarta')).toEqual({
      week: '2026-11-30',
      votingOpen: false,
      weekday: 0,
    });
  });

  it('picks highest vote count and breaks ties by earliest first nomination', () => {
    expect(
      pickMotwWinner([
        { nomineeId: '200000000000000001', votes: 3, earliestNominationAt: 200 },
        { nomineeId: '200000000000000002', votes: 3, earliestNominationAt: 100 },
        { nomineeId: '200000000000000003', votes: 2, earliestNominationAt: 50 },
      ]),
    ).toBe('200000000000000002');
    expect(pickMotwWinner([])).toBeNull();
  });
});
