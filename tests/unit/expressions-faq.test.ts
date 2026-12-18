import { describe, expect, it } from 'vitest';
import {
  DISCORD_PUBLIC_THREAD_TYPE,
  FORUM_FAQ_MAX_EXCERPT_CHARS,
  buildDiscordEmojiUrl,
  buildDiscordStickerUrl,
  sanitizeExpressionLabel,
  sanitizeForumFaqExcerpt,
  sanitizeForumFaqTitle,
  sanitizeShortcodeName,
  transformForumFaqThreads,
  transformGuildEmojis,
  transformGuildStickers,
  validateHubConfig,
} from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';

describe('T-054 shared config & D10 expression gallery transforms', () => {
  it('accepts optional channels.faq when omitted or set to a valid snowflake and rejects malformed IDs', () => {
    const withoutFaq = validateHubConfig(hubConfig, { environment: 'local' });
    expect(withoutFaq.success).toBe(true);

    const withFaq = validateHubConfig(
      {
        ...hubConfig,
        channels: {
          ...hubConfig.channels,
          faq: '158000000000000101',
        },
      },
      { environment: 'production' },
    );
    expect(withFaq.success).toBe(true);

    const invalidFaq = validateHubConfig(
      {
        ...hubConfig,
        channels: {
          ...hubConfig.channels,
          faq: 'not-a-snowflake',
        },
      },
      { environment: 'local' },
    );
    expect(invalidFaq.success).toBe(false);
  });

  it('builds official Discord CDN URLs for static/animated emojis and PNG/APNG/GIF/Lottie stickers', () => {
    expect(buildDiscordEmojiUrl('158000000000000201', false)).toBe(
      'https://cdn.discordapp.com/emojis/158000000000000201.png?size=96',
    );
    expect(buildDiscordEmojiUrl('158000000000000202', true)).toBe(
      'https://cdn.discordapp.com/emojis/158000000000000202.webp?size=96&animated=true',
    );
    expect(buildDiscordEmojiUrl('not-valid', false)).toBeNull();
    expect(buildDiscordEmojiUrl('000000000000000000', false)).toBeNull();

    expect(buildDiscordStickerUrl('158000000000000301', 1)).toBe(
      'https://cdn.discordapp.com/stickers/158000000000000301.png',
    );
    expect(buildDiscordStickerUrl('158000000000000302', 2)).toBe(
      'https://cdn.discordapp.com/stickers/158000000000000302.png',
    );
    expect(buildDiscordStickerUrl('158000000000000303', 3)).toBeNull();
    expect(buildDiscordStickerUrl('158000000000000304', 4)).toBe(
      'https://media.discordapp.net/stickers/158000000000000304.gif',
    );
  });

  it('strips unsafe characters, excludes unavailable emojis, deduplicates, and formats :shortcode:', () => {
    expect(sanitizeShortcodeName('waluh<script>!\u202E hype')).toBe('waluhscript_hype');
    expect(sanitizeExpressionLabel('Waluh <b>Glow</b> \u202E "Hi"')).toBe('Waluh Glow Hi');

    const emojis = transformGuildEmojis([
      { id: '158000000000000211', name: 'waluh_wave', animated: false, available: true },
      { id: '158000000000000211', name: 'waluh_wave_dup', animated: false, available: true },
      { id: '158000000000000212', name: 'waluh_dance', animated: true, available: true },
      { id: '158000000000000213', name: 'hidden_unavailable', animated: false, available: false },
      { id: null, name: 'unicode_only' },
    ]);

    expect(emojis).toEqual([
      {
        id: '158000000000000212',
        name: 'waluh_dance',
        shortcode: ':waluh_dance:',
        animated: true,
        imageUrl: 'https://cdn.discordapp.com/emojis/158000000000000212.webp?size=96&animated=true',
      },
      {
        id: '158000000000000211',
        name: 'waluh_wave',
        shortcode: ':waluh_wave:',
        animated: false,
        imageUrl: 'https://cdn.discordapp.com/emojis/158000000000000211.png?size=96',
      },
    ]);
  });

  it('transforms stickers cleanly across PNG, GIF, and Lottie formats while filtering unavailable ones', () => {
    const stickers = transformGuildStickers([
      {
        id: '158000000000000311',
        name: 'Sapa Waluh!',
        description: 'Salam <img src=x onerror=alert(1)> hangat',
        format_type: 1,
        available: true,
      },
      {
        id: '158000000000000312',
        name: 'Goyang',
        description: null,
        format_type: 4,
        available: true,
      },
      {
        id: '158000000000000313',
        name: 'Vektor',
        description: 'Lottie anim',
        format_type: 3,
        available: true,
      },
      {
        id: '158000000000000314',
        name: 'Disabled',
        description: null,
        format_type: 1,
        available: false,
      },
    ]);

    expect(stickers).toHaveLength(3);
    expect(stickers.find((s) => s.id === '158000000000000311')).toEqual({
      id: '158000000000000311',
      name: 'Sapa Waluh!',
      shortcode: ':Sapa_Waluh:',
      description: 'Salam hangat',
      format: 'png',
      imageUrl: 'https://cdn.discordapp.com/stickers/158000000000000311.png',
    });
    expect(stickers.find((s) => s.id === '158000000000000312')?.imageUrl).toBe(
      'https://media.discordapp.net/stickers/158000000000000312.gif',
    );
    expect(stickers.find((s) => s.id === '158000000000000313')?.imageUrl).toBeNull();
  });
});

describe('T-054 D6 forum FAQ sanitizer and thread transforms', () => {
  const FAQ_CHANNEL_ID = '158000000000000400';

  it('strips hostile HTML, javascript: links, bidi overrides, and mentions from FAQ titles and excerpts', () => {
    const cleanTitle = sanitizeForumFaqTitle(
      'Cara gabung <script>alert(1)</script> \u202E @everyone',
    );
    expect(cleanTitle).not.toContain('<script>');
    expect(cleanTitle).not.toContain('\u202E');
    expect(cleanTitle).not.toContain('@everyone');
    expect(cleanTitle).toContain('Cara gabung');

    const excerpt = sanitizeForumFaqExcerpt(
      '**Langkah 1:** Klik [panduan](javascript:alert(1)) <img src=x onerror=alert(1)> untuk <@200000000000000999> dan @here.',
    );
    expect(excerpt).toBeTruthy();
    expect(excerpt).not.toContain('javascript:');
    expect(excerpt).not.toContain('<img');
    expect(excerpt).not.toContain('<@');
    expect(excerpt).not.toContain('@here');
    expect(excerpt).toContain('Langkah 1:');
    expect(excerpt).toContain('panduan');
  });

  it('truncates oversized excerpts cleanly to FORUM_FAQ_MAX_EXCERPT_CHARS', () => {
    const longText = 'Panduan panjang untuk anggota baru. '.repeat(20);
    const excerpt = sanitizeForumFaqExcerpt(longText);
    expect(excerpt).not.toBeNull();
    if (excerpt === null) {
      return;
    }
    expect(excerpt.length).toBeLessThanOrEqual(FORUM_FAQ_MAX_EXCERPT_CHARS);
    expect(excerpt.endsWith('…')).toBe(true);
  });

  it('filters to public threads in the configured FAQ forum, deduplicates active/archived, and maps tags', () => {
    const result = transformForumFaqThreads({
      faqChannelId: FAQ_CHANNEL_ID,
      availableTags: [
        { id: '158000000000000410', name: 'Panduan' },
        { id: '158000000000000411', name: 'Voice' },
      ],
      activeThreads: [
        {
          id: '158000000000000421',
          parent_id: FAQ_CHANNEL_ID,
          type: DISCORD_PUBLIC_THREAD_TYPE,
          name: 'Cara membuat room voice sendiri',
          applied_tags: ['158000000000000411'],
          message_count: 4,
          thread_metadata: {
            archived: false,
            create_timestamp: '2026-12-10T08:00:00.000Z',
            archive_timestamp: '2026-12-12T08:00:00.000Z',
            locked: false,
          },
        },
        {
          // Private thread must NEVER leak publicly.
          id: '158000000000000422',
          parent_id: FAQ_CHANNEL_ID,
          type: 12,
          name: 'Private staff thread',
          applied_tags: [],
        },
        {
          // Different forum channel must be ignored.
          id: '158000000000000423',
          parent_id: '158000000000000999',
          type: DISCORD_PUBLIC_THREAD_TYPE,
          name: 'Other channel thread',
          applied_tags: [],
        },
      ],
      archivedThreads: [
        {
          // Duplicate of active thread should be ignored.
          id: '158000000000000421',
          parent_id: FAQ_CHANNEL_ID,
          type: DISCORD_PUBLIC_THREAD_TYPE,
          name: 'Duplicate archived copy',
          applied_tags: [],
          thread_metadata: { archived: true },
        },
        {
          id: '158000000000000424',
          parent_id: FAQ_CHANNEL_ID,
          type: DISCORD_PUBLIC_THREAD_TYPE,
          name: 'Aturan dasar komunitas',
          applied_tags: ['158000000000000410'],
          message_count: 2,
          thread_metadata: {
            archived: true,
            locked: true,
            create_timestamp: '2026-11-20T08:00:00.000Z',
            archive_timestamp: '2026-12-01T08:00:00.000Z',
          },
        },
      ],
      starterMessagesById: new Map([
        ['158000000000000421', 'Masuk ke kanal **Join to Create** untuk bikin room sendiri.'],
        ['158000000000000424', 'Saling menghargai dan jaga suasana santai di semua kanal.'],
      ]),
    });

    expect(result.availableTags).toHaveLength(2);
    expect(result.threads).toHaveLength(2);
    // Active thread sorts before archived thread.
    expect(result.threads[0]?.id).toBe('158000000000000421');
    expect(result.threads[0]?.archived).toBe(false);
    expect(result.threads[0]?.tags).toEqual([{ id: '158000000000000411', name: 'Voice' }]);
    expect(result.threads[0]?.excerpt).toBe(
      'Masuk ke kanal Join to Create untuk bikin room sendiri.',
    );

    expect(result.threads[1]?.id).toBe('158000000000000424');
    expect(result.threads[1]?.archived).toBe(true);
    expect(result.threads[1]?.locked).toBe(true);
    expect(result.threads[1]?.tags).toEqual([{ id: '158000000000000410', name: 'Panduan' }]);
  });
});
