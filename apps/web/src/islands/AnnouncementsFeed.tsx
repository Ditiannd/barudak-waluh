import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  FeedResponseSchema,
  type FeedItem,
  type FeedKey,
  type MarkdownBlock,
  type MarkdownInline,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface AnnouncementsFeedProps {
  feedKey: FeedKey;
  locale: Locale;
  timezone: string;
}

type FeedLoadState =
  | { status: 'loading' }
  | { status: 'ready'; items: FeedItem[]; updatedAt: string; stale: boolean }
  | { status: 'error' };

function renderInline(token: MarkdownInline, index: number) {
  switch (token.type) {
    case 'bold':
      return <strong key={index}>{token.text}</strong>;
    case 'italic':
      return <em key={index}>{token.text}</em>;
    case 'underline':
      return <u key={index}>{token.text}</u>;
    case 'strike':
      return <s key={index}>{token.text}</s>;
    case 'code':
      return (
        <code key={index} class="feed-inline-code">
          {token.text}
        </code>
      );
    case 'link':
      return (
        <a
          key={index}
          class="feed-link"
          href={token.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {token.label}
        </a>
      );
    default:
      return <span key={index}>{token.text}</span>;
  }
}

function renderBlock(block: MarkdownBlock, index: number) {
  const children = block.inlines.map((inline, i) => renderInline(inline, i));
  if (block.type === 'quote') {
    return (
      <blockquote key={index} class="feed-quote">
        {children}
      </blockquote>
    );
  }
  return (
    <p key={index} class="feed-paragraph">
      {children}
    </p>
  );
}

function formatTimestamp(iso: string, locale: Locale, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'id-ID', {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

/**
 * Sanitized announcements/channel feed island (T-009 / D1).
 * Renders pre-sanitized MarkdownBlock tokens purely via JSX text nodes (zero innerHTML, R6).
 */
export default function AnnouncementsFeed({ feedKey, locale, timezone }: AnnouncementsFeedProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<FeedLoadState>({ status: 'loading' });

  const loadFeed = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const response = await fetch(`/api/feed/${encodeURIComponent(feedKey)}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        setState({ status: 'error' });
        return;
      }
      const parsed = FeedResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        setState({ status: 'error' });
        return;
      }
      setState({
        status: 'ready',
        items: parsed.data.items,
        updatedAt: parsed.data.updatedAt,
        stale: parsed.data.stale,
      });
    } catch {
      setState({ status: 'error' });
    }
  }, [feedKey]);

  useEffect(() => {
    void loadFeed();
  }, [loadFeed]);

  if (state.status === 'loading') {
    return (
      <div class="feed-list" role="status" aria-busy="true" aria-label={t('feed.loading')}>
        <div class="feed-skeleton" />
        <div class="feed-skeleton" />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div class="feed-state-box" role="status">
        <p class="feed-state-text">{t('state.unavailable')}</p>
        <button
          type="button"
          class="btn btn-secondary"
          onClick={() => {
            void loadFeed();
          }}
        >
          {t('feed.retry')}
        </button>
      </div>
    );
  }

  if (state.items.length === 0) {
    return (
      <div class="feed-state-box" role="status">
        <p class="feed-state-text">{t('feed.empty')}</p>
      </div>
    );
  }

  const minutesAgo = Math.max(
    1,
    Math.round((Date.now() - new Date(state.updatedAt).getTime()) / 60_000),
  );

  return (
    <div class="feed-wrapper">
      {state.stale && (
        <p class="feed-stale-notice" role="status">
          {t('state.outdated', { n: minutesAgo })}
        </p>
      )}
      <div class="feed-list">
        {state.items.map((item) => (
          <article key={item.id} class="feed-card">
            <header class="feed-card-header">
              {item.authorAvatarUrl && (
                <img
                  class="feed-avatar"
                  src={item.authorAvatarUrl}
                  alt=""
                  width="32"
                  height="32"
                  loading="lazy"
                />
              )}
              <span class="feed-author">{item.authorName}</span>
              <time class="feed-time" dateTime={item.createdAt}>
                {formatTimestamp(item.createdAt, locale, timezone)}
              </time>
            </header>
            <div class="feed-body">{item.blocks.map((block, idx) => renderBlock(block, idx))}</div>
            {item.attachments.length > 0 && (
              <div class="feed-attachments">
                {item.attachments.map((att) => (
                  <a
                    key={att.id}
                    class="feed-attachment-link"
                    href={att.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('feed.attachmentLabel')}: {att.filename}
                  </a>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
