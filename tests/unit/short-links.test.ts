import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHORT_LINK_SOURCE,
  formatLinkClickDay,
  parseShortLinkSource,
} from '@barudak-waluh/shared';

describe('short-link helpers (TB-015 / BW-28)', () => {
  it('defaults empty or missing source to direct and normalizes valid campaign slugs', () => {
    expect(parseShortLinkSource(undefined)).toBe(DEFAULT_SHORT_LINK_SOURCE);
    expect(parseShortLinkSource('')).toBe('direct');
    expect(parseShortLinkSource('   ')).toBe('direct');
    expect(parseShortLinkSource('IG')).toBe('ig');
    expect(parseShortLinkSource('TikTok_Bio-2026')).toBe('tiktok_bio-2026');
    expect(parseShortLinkSource('a'.repeat(32))).toBe('a'.repeat(32));
  });

  it('rejects hostile, malformed, or overly long source slugs', () => {
    expect(parseShortLinkSource('-leading-dash')).toBeNull();
    expect(parseShortLinkSource('_leading_underscore')).toBeNull();
    expect(parseShortLinkSource('has space')).toBeNull();
    expect(parseShortLinkSource('bad!slug')).toBeNull();
    expect(parseShortLinkSource('<script>')).toBeNull();
    expect(parseShortLinkSource('a'.repeat(33))).toBeNull();
  });

  it('formats daily bucket keys in the configured IANA timezone', () => {
    // 2026-12-03T17:30:00Z is 2026-12-04 00:30 in Asia/Jakarta (UTC+7).
    const unixSeconds = Math.floor(Date.UTC(2026, 11, 3, 17, 30, 0) / 1000);
    expect(formatLinkClickDay(unixSeconds, 'Asia/Jakarta')).toBe('2026-12-04');
    expect(formatLinkClickDay(unixSeconds, 'UTC')).toBe('2026-12-03');
  });
});
