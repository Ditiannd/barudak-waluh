import { describe, expect, it } from 'vitest';
import {
  DiscordInviteResponseSchema,
  StatusResponseSchema,
  buildGuildAssetUrl,
  buildInviteStatusData,
  extractInviteCode,
} from '@barudak-waluh/shared';

describe('invite stats parser and counts (T-008 / A3)', () => {
  it('extracts valid Discord invite codes and rejects untrusted hosts or paths', () => {
    expect(extractInviteCode('https://discord.gg/HnkvEJ7T9c')).toBe('HnkvEJ7T9c');
    expect(extractInviteCode('https://discord.com/invite/AbC-1234')).toBe('AbC-1234');
    expect(extractInviteCode('https://discordapp.com/invite/sampleCode')).toBe('sampleCode');

    expect(extractInviteCode('http://discord.gg/HnkvEJ7T9c')).toBeNull();
    expect(extractInviteCode('https://evil.example/HnkvEJ7T9c')).toBeNull();
    expect(extractInviteCode('https://discord.gg/../admin')).toBeNull();
    expect(extractInviteCode('https://discord.com/channels/123/456')).toBeNull();
    expect(extractInviteCode('not-a-url')).toBeNull();
  });

  it('builds safe Discord CDN URLs for static and animated hashes and rejects invalid hashes', () => {
    expect(buildGuildAssetUrl('icons', '100000000000000001', 'abc123_hash')).toBe(
      'https://cdn.discordapp.com/icons/100000000000000001/abc123_hash.png?size=128',
    );
    expect(buildGuildAssetUrl('icons', '100000000000000001', 'a_animated99')).toBe(
      'https://cdn.discordapp.com/icons/100000000000000001/a_animated99.gif?size=128',
    );
    expect(buildGuildAssetUrl('banners', '100000000000000001', 'banner_hash')).toBe(
      'https://cdn.discordapp.com/banners/100000000000000001/banner_hash.png?size=600',
    );

    expect(buildGuildAssetUrl('icons', '100000000000000001', null)).toBeNull();
    expect(buildGuildAssetUrl('icons', '100000000000000001', '../bad')).toBeNull();
    expect(buildGuildAssetUrl('icons', 'not-a-snowflake', 'abc123')).toBeNull();
  });

  it('computes humans = members - botCount and clamps to zero when members < botCount', () => {
    const parsed = DiscordInviteResponseSchema.parse({
      code: 'TestCode99',
      approximate_member_count: 150,
      approximate_presence_count: 42,
      guild: {
        id: '100000000000000001',
        name: 'Synthetic Guild',
        description: 'Community hangout',
        icon: 'icon_hash_01',
        banner: 'a_banner_02',
        premium_subscription_count: 7,
      },
    });

    const data = buildInviteStatusData(parsed, {
      fallbackGuildId: '100000000000000001',
      fallbackSiteName: 'Synthetic Guild',
      inviteUrl: 'https://discord.gg/TestCode99',
      botCount: 13,
    });

    expect(data.counts).toEqual({
      members: 150,
      online: 42,
      humans: 137,
    });
    expect(data.guild).toEqual({
      id: '100000000000000001',
      name: 'Synthetic Guild',
      description: 'Community hangout',
      iconUrl: 'https://cdn.discordapp.com/icons/100000000000000001/icon_hash_01.png?size=128',
      bannerUrl: 'https://cdn.discordapp.com/banners/100000000000000001/a_banner_02.gif?size=600',
      boostCount: 7,
    });

    const validated = StatusResponseSchema.parse({
      ...data,
      updatedAt: '2026-12-02T07:00:00.000Z',
      stale: false,
    });
    expect(validated.counts.humans).toBe(137);

    const tinyServer = buildInviteStatusData(
      DiscordInviteResponseSchema.parse({
        code: 'Tiny01',
        approximate_member_count: 5,
        approximate_presence_count: 2,
      }),
      {
        fallbackGuildId: '100000000000000001',
        fallbackSiteName: 'Tiny Server',
        inviteUrl: 'https://discord.gg/Tiny01',
        botCount: 13,
      },
    );
    expect(tinyServer.counts.humans).toBe(0);
    expect(tinyServer.guild.id).toBe('100000000000000001');
    expect(tinyServer.guild.name).toBe('Tiny Server');
  });

  it('keeps counts null when Discord omits approximate counts', () => {
    const parsed = DiscordInviteResponseSchema.parse({
      code: 'NoCounts1',
    });
    const data = buildInviteStatusData(parsed, {
      fallbackGuildId: '100000000000000001',
      fallbackSiteName: 'Fallback Guild',
      inviteUrl: 'https://discord.gg/NoCounts1',
      botCount: 13,
    });
    expect(data.counts).toEqual({
      members: null,
      online: null,
      humans: null,
    });
  });
});
