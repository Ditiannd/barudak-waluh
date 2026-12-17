import type { PublicQuoteItem } from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface QuoteWallProps {
  locale: Locale;
  quotes: readonly PublicQuoteItem[] | null;
  loading?: boolean;
  error?: boolean;
  stale?: boolean;
  onRetry?: () => void;
  timezone?: string;
}

function formatQuoteDate(iso: string, locale: Locale, timezone: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: timezone,
    }).format(parsed);
  } catch {
    return '';
  }
}

/**
 * Accessible bilingual Quote Wall component (`T-023` / `D3`) mounted as a tab inside `CommunityHub`.
 * Renders sanitized Discord quote text strictly through text nodes (zero `innerHTML`, zero inline styles,
 * Dark Red tokens only) with skeleton loading, empty, error-retry, and stale states.
 */
export default function QuoteWall({
  locale,
  quotes,
  loading = false,
  error = false,
  stale = false,
  onRetry,
  timezone = 'Asia/Jakarta',
}: QuoteWallProps) {
  const t = createTranslator(locale);

  if (loading) {
    return (
      <div class="comm-stack" aria-busy="true">
        <p class="sr-only" role="status" aria-live="polite">
          {t('quotes.loading')}
        </p>
        <div class="comm-grid" aria-hidden="true">
          <div class="card comm-card comm-skeleton-card">
            <span class="comm-skeleton-line comm-skeleton-line--lg" />
            <span class="comm-skeleton-line comm-skeleton-line--md" />
            <span class="comm-skeleton-line comm-skeleton-line--sm" />
          </div>
          <div class="card comm-card comm-skeleton-card">
            <span class="comm-skeleton-line comm-skeleton-line--lg" />
            <span class="comm-skeleton-line comm-skeleton-line--md" />
            <span class="comm-skeleton-line comm-skeleton-line--sm" />
          </div>
          <div class="card comm-card comm-skeleton-card">
            <span class="comm-skeleton-line comm-skeleton-line--lg" />
            <span class="comm-skeleton-line comm-skeleton-line--md" />
            <span class="comm-skeleton-line comm-skeleton-line--sm" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div class="comm-error-box" role="alert">
        <p class="comm-muted">{t('quotes.error')}</p>
        {onRetry ? (
          <button type="button" class="btn btn-secondary" onClick={onRetry}>
            {t('quotes.retry')}
          </button>
        ) : null}
      </div>
    );
  }

  if (!quotes || quotes.length === 0) {
    return <p class="comm-empty">{t('quotes.empty')}</p>;
  }

  return (
    <div class="comm-stack">
      {stale ? (
        <p class="comm-stale-note" role="status">
          {t('quotes.staleNotice')}
        </p>
      ) : null}
      <div class="comm-grid" aria-label={t('quotes.heading')}>
        {quotes.map((quote) => {
          const dateStr = formatQuoteDate(quote.createdAt, locale, timezone);
          return (
            <figure key={quote.messageId} class="card comm-card comm-quote-card">
              <blockquote class="comm-blockquote">{quote.content}</blockquote>
              <figcaption class="comm-quote-meta">
                <span class="comm-quote-author">{quote.authorName}</span>
                {dateStr ? (
                  <time class="comm-meta" dateTime={quote.createdAt}>
                    {dateStr}
                  </time>
                ) : null}
              </figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
