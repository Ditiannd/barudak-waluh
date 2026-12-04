import { z } from './zod-setup';

const MAX_MARKDOWN_INPUT_CHARS = 4_000;
const MAX_INLINE_TOKENS = 200;
const MAX_BLOCKS = 40;

// Strip C0/C1 control chars (except \n) and Unicode bidirectional override characters (SECURITY.md §6).
// eslint-disable-next-line no-control-regex
const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const DISCORD_MENTION_RE = /<[@#][!&]?\d{17,20}>/g;
const MASS_MENTION_RE = /@(everyone|here)\b/gi;

export const MarkdownInlineSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('bold'), text: z.string() }),
  z.object({ type: z.literal('italic'), text: z.string() }),
  z.object({ type: z.literal('underline'), text: z.string() }),
  z.object({ type: z.literal('strike'), text: z.string() }),
  z.object({ type: z.literal('code'), text: z.string() }),
  z.object({
    type: z.literal('link'),
    label: z.string().min(1),
    href: z.string().url(),
  }),
]);

export type MarkdownInline = z.infer<typeof MarkdownInlineSchema>;

export const MarkdownBlockSchema = z.object({
  type: z.enum(['paragraph', 'quote']),
  inlines: z.array(MarkdownInlineSchema),
});

export type MarkdownBlock = z.infer<typeof MarkdownBlockSchema>;

/** Validates that a URL is strictly http:// or https:// (never javascript:, data:, vbscript:). */
export function sanitizeSafeHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Normalizes and strips hostile control/bidi chars and Discord mass-mention tokens. */
export function normalizeDiscordFeedText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(MASS_MENTION_RE, '$1')
    .replace(DISCORD_MENTION_RE, '')
    .slice(0, MAX_MARKDOWN_INPUT_CHARS);
}

// Single-pass bounded inline tokenizer: [label](url), bare https://url, `code`, **bold**, __underline__, ~~strike~~, *italic*.
const INLINE_TOKEN_RE =
  /\[([^\]\n]{1,120})\]\(([^)\s]{1,512})\)|(https?:\/\/[^\s<>()[\]{}"'`]{1,512})|`([^`\n]{1,200})`|\*\*([^*\n]{1,300})\*\*|__([^_\n]{1,300})__|~~([^~\n]{1,300})~~|\*([^*\n]{1,300})\*/g;

function pushTextToken(tokens: MarkdownInline[], text: string): void {
  if (!text) {
    return;
  }
  const last = tokens[tokens.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    tokens.push({ type: 'text', text });
  }
}

function tokenizeInlines(line: string): MarkdownInline[] {
  const tokens: MarkdownInline[] = [];
  let lastIndex = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(line)) !== null) {
    if (tokens.length >= MAX_INLINE_TOKENS) {
      break;
    }

    if (match.index > lastIndex) {
      pushTextToken(tokens, line.slice(lastIndex, match.index));
    }

    const [
      fullMatch,
      mdLinkLabel,
      mdLinkHref,
      bareUrl,
      codeText,
      boldText,
      underlineText,
      strikeText,
      italicText,
    ] = match;

    if (mdLinkLabel !== undefined && mdLinkHref !== undefined) {
      const safeHref = sanitizeSafeHttpUrl(mdLinkHref);
      if (safeHref) {
        tokens.push({ type: 'link', label: mdLinkLabel.trim() || safeHref, href: safeHref });
      } else {
        // Reject javascript:/data:/vbscript: links by rendering only plain label text.
        pushTextToken(tokens, mdLinkLabel);
      }
    } else if (bareUrl !== undefined) {
      const cleanedUrl = bareUrl.replace(/[.,!?;:]+$/, '');
      const trailingPunct = bareUrl.slice(cleanedUrl.length);
      const safeHref = sanitizeSafeHttpUrl(cleanedUrl);
      if (safeHref) {
        tokens.push({ type: 'link', label: cleanedUrl, href: safeHref });
      } else {
        pushTextToken(tokens, cleanedUrl);
      }
      if (trailingPunct) {
        pushTextToken(tokens, trailingPunct);
      }
    } else if (codeText !== undefined) {
      tokens.push({ type: 'code', text: codeText });
    } else if (boldText !== undefined) {
      tokens.push({ type: 'bold', text: boldText });
    } else if (underlineText !== undefined) {
      tokens.push({ type: 'underline', text: underlineText });
    } else if (strikeText !== undefined) {
      tokens.push({ type: 'strike', text: strikeText });
    } else if (italicText !== undefined) {
      tokens.push({ type: 'italic', text: italicText });
    } else {
      pushTextToken(tokens, fullMatch);
    }

    lastIndex = INLINE_TOKEN_RE.lastIndex;
  }

  if (lastIndex < line.length && tokens.length < MAX_INLINE_TOKENS) {
    pushTextToken(tokens, line.slice(lastIndex));
  }

  return tokens;
}

/**
 * Parses hostile Discord-originated text into a strict allow-list AST (`MarkdownBlock[]`).
 * Intended to run at cache-fill time (docs/DESIGN.md §9); rendered strictly as text nodes
 * and allow-listed tags with zero `innerHTML` (AGENTS.md R6, docs/SECURITY.md §6).
 */
export function sanitizeDiscordMarkdown(raw: string): MarkdownBlock[] {
  const normalized = normalizeDiscordFeedText(raw);
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];

  for (const rawLine of lines) {
    if (blocks.length >= MAX_BLOCKS) {
      break;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const isQuote = trimmed.startsWith('> ');
    const content = isQuote ? trimmed.slice(2).trim() : trimmed;
    if (!content) {
      continue;
    }

    const inlines = tokenizeInlines(content);
    if (inlines.length > 0) {
      blocks.push({
        type: isQuote ? 'quote' : 'paragraph',
        inlines,
      });
    }
  }

  return blocks;
}
