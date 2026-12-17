import { describe, expect, it } from 'vitest';
import {
  DISCORD_APPLICATION_COMMAND_TYPES,
  DiscordInteractionPayloadSchema,
  QUOTE_CONTENT_MAX_CHARS,
  StaffUpdateQuoteRequestSchema,
  extractCuratedChannelQuotes,
  getResolvedTargetMessage,
  isQuoteAuthorExcluded,
  isQuoteContextCommandName,
  sanitizeQuoteAuthorName,
  sanitizeQuoteText,
} from '@barudak-waluh/shared';

describe('Quote Wall schemas & sanitizer (T-023 / D3 / J2)', () => {
  it('strips mentions, markdown links, bare URLs, control/bidi chars, and normalizes custom emojis', () => {
    const raw =
      'Halo <@200000000000000101> <@&200000000000000102> <#200000000000000103> @everyone @here ' +
      'cek [aturan](https://evil.example/x) https://discord.gg/abc123 www.spam.test ' +
      'keren <a:waluh_spin:200000000000000104>\u202E\u0007\u200B!';

    const clean = sanitizeQuoteText(raw);
    expect(clean).toBe('Halo cek aturan keren :waluh_spin:!');
    expect(clean).not.toContain('@everyone');
    expect(clean).not.toContain('@here');
    expect(clean).not.toContain('https://');
    expect(clean).not.toContain('discord.gg');
    expect(clean).not.toContain('www.spam.test');
    expect(clean).not.toContain('\u202E');
    expect(clean).not.toContain('\u0007');
  });

  it('strips markdown links whose label is itself a URL and caps length at QUOTE_CONTENT_MAX_CHARS', () => {
    const urlLabel = sanitizeQuoteText('[https://phish.example](https://phish.example) mabar yuk');
    expect(urlLabel).toBe('mabar yuk');

    const longText = 'a'.repeat(QUOTE_CONTENT_MAX_CHARS + 50);
    const capped = sanitizeQuoteText(longText);
    expect(capped.length).toBe(QUOTE_CONTENT_MAX_CHARS);
    expect(capped.endsWith('…')).toBe(true);
  });

  it('sanitizes author names and excludes Discord bots and hidden bots (including trademark symbols)', () => {
    expect(sanitizeQuoteAuthorName('Nanda <@200000000000000101> https://x.test')).toBe('Nanda');

    const hidden = ['Discortics', 'Make it a Quote', 'ProBot'];
    expect(isQuoteAuthorExcluded({ username: 'AnyBot', bot: true }, hidden)).toBe(true);
    expect(isQuoteAuthorExcluded({ username: 'Discortics™', bot: false }, hidden)).toBe(true);
    expect(
      isQuoteAuthorExcluded({ username: 'quote_helper', global_name: 'Make it a Quote' }, hidden),
    ).toBe(true);
    expect(isQuoteAuthorExcluded({ username: 'nanda_waluh', bot: false }, hidden)).toBe(false);
  });

  it('matches supported J2 Message Context Menu command names case-insensitively', () => {
    expect(isQuoteContextCommandName('Send to website')).toBe(true);
    expect(isQuoteContextCommandName('  SEND   TO WEBSITE ')).toBe(true);
    expect(isQuoteContextCommandName('Kirim ke website')).toBe(true);
    expect(isQuoteContextCommandName('quote')).toBe(true);
    expect(isQuoteContextCommandName('delete message')).toBe(false);
    expect(isQuoteContextCommandName(null)).toBe(false);
  });

  it('extracts curated channel quotes with string snowflakes, bot filtering, and optional reaction filter', () => {
    const preciseSnowflake = '1542413934403915876';
    const messages = [
      {
        id: preciseSnowflake,
        channel_id: '200000000000000201',
        content: 'Mabar malam ini santai aja @everyone',
        timestamp: '2026-12-10T12:00:00.000Z',
        author: {
          id: '200000000000000301',
          username: 'raka',
          global_name: 'Raka Waluh',
          bot: false,
        },
        reactions: [{ count: 2, emoji: { id: null, name: '⭐' } }],
      },
      {
        id: '200000000000000202',
        channel_id: '200000000000000201',
        content: 'Bot generated card',
        timestamp: '2026-12-10T11:00:00.000Z',
        author: {
          id: '200000000000000302',
          username: 'Make it a Quote',
          bot: false,
        },
        reactions: [{ count: 5, emoji: { id: null, name: '⭐' } }],
      },
      {
        id: '200000000000000203',
        channel_id: '200000000000000201',
        content: 'https://only-link.example',
        timestamp: '2026-12-10T10:00:00.000Z',
        author: {
          id: '200000000000000303',
          username: 'siti',
          bot: false,
        },
        reactions: [{ count: 1, emoji: { id: null, name: '⭐' } }],
      },
    ];

    const extracted = extractCuratedChannelQuotes(messages, {
      channelId: '200000000000000201',
      hiddenMembers: ['Make it a Quote'],
      requiredReactionEmoji: '⭐',
    });

    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.messageId).toBe(preciseSnowflake);
    expect(typeof extracted[0]?.messageId).toBe('string');
    expect(extracted[0]?.authorName).toBe('Raka Waluh');
    expect(extracted[0]?.content).toBe('Mabar malam ini santai aja');

    // Without matching reaction emoji -> filtered out
    const noMatch = extractCuratedChannelQuotes(messages, {
      channelId: '200000000000000201',
      hiddenMembers: ['Make it a Quote'],
      requiredReactionEmoji: '🔥',
    });
    expect(noMatch).toHaveLength(0);
  });

  it('validates Discord Message Context Menu interaction payloads and strict staff moderation updates', () => {
    const payload = DiscordInteractionPayloadSchema.parse({
      id: '300000000000001100',
      application_id: '300000000000001101',
      type: 2,
      guild_id: '1542413934403915876',
      channel_id: '300000000000001102',
      data: {
        id: '300000000000001103',
        name: 'Send to website',
        type: DISCORD_APPLICATION_COMMAND_TYPES.MESSAGE,
        target_id: '300000000000001104',
        resolved: {
          messages: {
            '300000000000001104': {
              id: '300000000000001104',
              channel_id: '300000000000001102',
              content: 'Kopi dulu baru rank!',
              timestamp: '2026-12-10T12:00:00.000Z',
              author: {
                id: '300000000000001105',
                username: 'budi',
                global_name: 'Budi',
                bot: false,
              },
            },
          },
        },
      },
    });

    const target = getResolvedTargetMessage(payload);
    expect(target?.id).toBe('300000000000001104');
    expect(target?.content).toBe('Kopi dulu baru rank!');

    // Reject unknown extra keys on StaffUpdateQuoteRequestSchema
    expect(StaffUpdateQuoteRequestSchema.safeParse({ hidden: true }).success).toBe(true);
    expect(StaffUpdateQuoteRequestSchema.safeParse({ hidden: true, extra: 1 }).success).toBe(false);
  });
});
