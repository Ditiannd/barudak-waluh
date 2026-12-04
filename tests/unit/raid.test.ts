import { describe, expect, it } from 'vitest';
import {
  evaluateRaidSnapshot,
  snowflakeCreatedAtSeconds,
  type DiscordGuildMemberListItem,
} from '@barudak-waluh/shared';

const DISCORD_EPOCH_MS = 1_420_070_400_000n;

function makeSnowflakeAt(unixSeconds: number, seq = 1n): string {
  const deltaMs = BigInt(unixSeconds) * 1000n - DISCORD_EPOCH_MS;
  return ((deltaMs << 22n) | seq).toString();
}

describe('Raid detector pure logic (TB-023 / BW-33)', () => {
  const thresholds = {
    joinsInWindow: 5,
    windowMinutes: 10,
    youngAccountDays: 3,
    youngAccountCount: 3,
  };
  const now = 1_765_600_000;

  it('extracts snowflake creation timestamps using BigInt without losing precision', () => {
    const id = makeSnowflakeAt(now - 3600, 42n);
    expect(snowflakeCreatedAtSeconds(id)).toBe(now - 3600);
    expect(snowflakeCreatedAtSeconds('not-a-snowflake')).toBeNull();
  });

  it('returns normal state for calm traffic and excludes bots', () => {
    const members: DiscordGuildMemberListItem[] = [
      // 2 recent human joins (mature accounts)
      {
        user: { id: makeSnowflakeAt(now - 90 * 86_400, 1n) },
        joined_at: new Date((now - 120) * 1000).toISOString(),
      },
      {
        user: { id: makeSnowflakeAt(now - 45 * 86_400, 2n) },
        joined_at: new Date((now - 60) * 1000).toISOString(),
      },
      // 5 bots joining at once must be ignored
      ...Array.from({ length: 5 }, (_, idx) => ({
        user: { id: makeSnowflakeAt(now - 60, BigInt(10 + idx)), bot: true },
        joined_at: new Date((now - 30) * 1000).toISOString(),
      })),
      // Old join outside the 10-minute window
      {
        user: { id: makeSnowflakeAt(now - 3600, 99n) },
        joined_at: new Date((now - 3600) * 1000).toISOString(),
      },
    ];

    const result = evaluateRaidSnapshot(members, thresholds, now);
    expect(result.alertActive).toBe(false);
    expect(result.recentJoins).toBe(2);
    expect(result.youngAccounts).toBe(0);
    expect(result.reasons).toEqual([]);
  });

  it('triggers join_spike when human joins reach threshold in window', () => {
    const members: DiscordGuildMemberListItem[] = Array.from({ length: 5 }, (_, idx) => ({
      user: { id: makeSnowflakeAt(now - 60 * 86_400, BigInt(idx + 1)) },
      joined_at: new Date((now - 60 * idx) * 1000).toISOString(),
    }));

    const result = evaluateRaidSnapshot(members, thresholds, now);
    expect(result.alertActive).toBe(true);
    expect(result.recentJoins).toBe(5);
    expect(result.youngAccounts).toBe(0);
    expect(result.reasons).toEqual(['join_spike']);
  });

  it('triggers young_accounts when 3+ accounts younger than 3 days join in window', () => {
    const members: DiscordGuildMemberListItem[] = Array.from({ length: 3 }, (_, idx) => ({
      user: { id: makeSnowflakeAt(now - 3600, BigInt(idx + 1)) },
      joined_at: new Date((now - 90) * 1000).toISOString(),
    }));

    const result = evaluateRaidSnapshot(members, thresholds, now);
    expect(result.alertActive).toBe(true);
    expect(result.recentJoins).toBe(3);
    expect(result.youngAccounts).toBe(3);
    expect(result.reasons).toEqual(['young_accounts']);
  });
});
