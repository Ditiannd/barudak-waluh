import { describe, expect, it } from 'vitest';
import {
  normalizeDiscordFeedText,
  sanitizeDiscordMarkdown,
  sanitizeSafeHttpUrl,
  transformFeedMessages,
  type MarkdownBlock,
  type MarkdownInline,
} from '@barudak-waluh/shared';

function collectInlines(blocks: readonly MarkdownBlock[]): MarkdownInline[] {
  return blocks.flatMap((block) => block.inlines);
}

describe('Discord-markdown allow-list sanitizer & XSS corpus (T-009 / D1)', () => {
  it('neutralizes raw HTML and XSS payloads into inert plain text tokens', () => {
    const xssPayloads = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<svg/onload=alert(1)>',
      '<iframe src="javascript:alert(1)"></iframe>',
      '"><script>document.cookie</script>',
    ];

    for (const payload of xssPayloads) {
      const blocks = sanitizeDiscordMarkdown(payload);
      const inlines = collectInlines(blocks);
      expect(inlines.length).toBeGreaterThan(0);
      for (const token of inlines) {
        expect(token.type).not.toBe('link');
      }
      // Every token is plain text or safe inline formatting; never raw HTML execution.
      expect(inlines.every((token) => token.type === 'text')).toBe(true);
    }
  });

  it('rejects javascript:, data:, and vbscript: links in markdown and bare URLs', () => {
    const unsafeLinks = [
      '[click](javascript:alert(1))',
      '[click](JAVASCRIPT:alert(1))',
      '[click](data:text/html,<script>alert(1)</script>)',
      '[click](vbscript:msgbox(1))',
      '[click](file:///etc/passwd)',
    ];

    for (const input of unsafeLinks) {
      const blocks = sanitizeDiscordMarkdown(input);
      const inlines = collectInlines(blocks);
      const links = inlines.filter((token) => token.type === 'link');
      expect(links).toHaveLength(0);
      expect(inlines.some((token) => token.type === 'text' && token.text.includes('click'))).toBe(
        true,
      );
    }

    expect(sanitizeSafeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSafeHttpUrl('data:text/html,hi')).toBeNull();
    expect(sanitizeSafeHttpUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeSafeHttpUrl('https://discord.com/invite/barudak')).toBe(
      'https://discord.com/invite/barudak',
    );
    expect(sanitizeSafeHttpUrl('http://example.com/path')).toBe('http://example.com/path');
  });

  it('strips C0/C1 control characters, bidi overrides, and neutralizes Discord mentions', () => {
    const hostile =
      'Halo\u0000 \u202E@everyone dan @here <@123456789012345678> <#987654321098765432>';
    const normalized = normalizeDiscordFeedText(hostile);

    expect(normalized).not.toContain('\u0000');
    expect(normalized).not.toContain('\u202E');
    expect(normalized).not.toContain('@everyone');
    expect(normalized).not.toContain('@here');
    expect(normalized).not.toContain('<@123456789012345678>');
    expect(normalized).not.toContain('<#987654321098765432>');
    expect(normalized).toContain('everyone');
    expect(normalized).toContain('here');
  });

  it('parses allow-listed Discord markdown blocks and inline tokens safely', () => {
    const md = [
      '**Pengumuman** *penting* __hari ini__ ~~lama~~ `kode`',
      '',
      '> Kutipan dari [Discord](https://discord.com) dan https://example.com.',
    ].join('\n');

    const blocks = sanitizeDiscordMarkdown(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.type).toBe('paragraph');
    expect(blocks[1]?.type).toBe('quote');

    const firstInlines = blocks[0]?.inlines ?? [];
    expect(firstInlines).toContainEqual({ type: 'bold', text: 'Pengumuman' });
    expect(firstInlines).toContainEqual({ type: 'italic', text: 'penting' });
    expect(firstInlines).toContainEqual({ type: 'underline', text: 'hari ini' });
    expect(firstInlines).toContainEqual({ type: 'strike', text: 'lama' });
    expect(firstInlines).toContainEqual({ type: 'code', text: 'kode' });

    const quoteInlines = blocks[1]?.inlines ?? [];
    expect(quoteInlines).toContainEqual({
      type: 'link',
      label: 'Discord',
      href: 'https://discord.com/',
    });
    expect(quoteInlines).toContainEqual({
      type: 'link',
      label: 'https://example.com',
      href: 'https://example.com/',
    });
  });

  it('filters out bots and hidden members, validates Discord CDN attachments, and respects limit', () => {
    const messages = [
      {
        id: '100000000000000001',
        content: 'Bot message should be excluded',
        timestamp: '2026-12-04T01:00:00.000Z',
        edited_timestamp: null,
        author: {
          id: '200000000000000001',
          username: 'HelperBot',
          global_name: 'HelperBot',
          avatar: null,
          bot: true,
        },
        attachments: [],
      },
      {
        id: '100000000000000002',
        content: 'Hidden bot without bot flag should still be excluded',
        timestamp: '2026-12-04T01:05:00.000Z',
        edited_timestamp: null,
        author: {
          id: '200000000000000002',
          username: 'Arcane',
          global_name: 'Arcane',
          avatar: null,
        },
        attachments: [],
      },
      {
        id: '100000000000000003',
        content: '   ',
        timestamp: '2026-12-04T01:10:00.000Z',
        edited_timestamp: null,
        author: {
          id: '200000000000000003',
          username: 'member_kosong',
          global_name: null,
          avatar: null,
        },
        attachments: [],
      },
      {
        id: '100000000000000004',
        content: 'Jadwal mabar malam ini **20:00 WIB**.',
        timestamp: '2026-12-04T01:15:00.000Z',
        edited_timestamp: null,
        author: {
          id: '200000000000000004',
          username: 'nanda',
          global_name: 'Nanda',
          avatar: 'a1b2c3d4e5',
        },
        attachments: [
          {
            id: '300000000000000001',
            url: 'https://cdn.discordapp.com/attachments/1/2/poster.png',
            filename: 'poster.png',
            content_type: 'image/png',
          },
          {
            id: '300000000000000002',
            url: 'https://evil.example/tracker.png',
            filename: 'tracker.png',
            content_type: 'image/png',
          },
        ],
      },
      {
        id: '100000000000000005',
        content: 'Pesan kedua yang melewati batas limit',
        timestamp: '2026-12-04T01:20:00.000Z',
        edited_timestamp: null,
        author: {
          id: '200000000000000005',
          username: 'budi',
          global_name: 'Budi',
          avatar: null,
        },
        attachments: [],
      },
    ];

    const result = transformFeedMessages(messages, {
      hiddenMembers: ['Arcane', 'ProBot'],
      limit: 1,
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe('100000000000000004');
    expect(result[0]?.authorName).toBe('Nanda');
    expect(result[0]?.attachments).toHaveLength(1);
    expect(result[0]?.attachments[0]?.url).toBe(
      'https://cdn.discordapp.com/attachments/1/2/poster.png',
    );
    expect(result[0]?.attachments[0]?.isImage).toBe(true);
  });
});
