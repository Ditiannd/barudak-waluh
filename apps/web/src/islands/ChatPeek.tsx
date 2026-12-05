import { useCallback, useEffect, useState } from 'preact/hooks';
import { PeekResponseSchema, type PeekBubble, type PeekResponse } from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface ChatPeekProps {
  locale: Locale;
  timezone?: string;
  embedded?: boolean;
}

function formatPeekTime(iso: string, locale: Locale, timezone: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(parsed);
  } catch {
    return '';
  }
}

function minutesSince(iso: string): number {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return 1;
  }
  return Math.max(1, Math.round((Date.now() - parsed) / 60_000));
}

function renderBubble(bubble: PeekBubble, locale: Locale, timezone: string, blurredLabel: string) {
  if (bubble.kind === 'blurred') {
    const barClass = `peek-bar peek-bar--${bubble.lengthBucket}`;
    return (
      <li key={bubble.id} class="peek-item peek-item--blurred" aria-label={blurredLabel}>
        <div class="peek-blurred-shell" aria-hidden="true">
          <span class={barClass} />
        </div>
        <time class="peek-time" dateTime={bubble.createdAt}>
          {formatPeekTime(bubble.createdAt, locale, timezone)}
        </time>
      </li>
    );
  }

  return (
    <li key={bubble.id} class="peek-item peek-item--readable">
      <div class="peek-item-head">
        {bubble.authorAvatarUrl ? (
          <img
            src={bubble.authorAvatarUrl}
            alt=""
            class="peek-avatar"
            width="28"
            height="28"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span class="peek-avatar peek-avatar--fallback" aria-hidden="true">
            {bubble.authorName.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span class="peek-author">{bubble.authorName}</span>
        <time class="peek-time" dateTime={bubble.createdAt}>
          {formatPeekTime(bubble.createdAt, locale, timezone)}
        </time>
      </div>
      <p class="peek-text">{bubble.text}</p>
    </li>
  );
}

/**
 * Intip obrolan island (TB-005 / BW-05).
 * Displays 60 s delayed `#chat-su` bubbles: blurred placeholders by default (no text, no avatar),
 * and sanitized readable messages only for members who opted in via `peek_messages`.
 */
export default function ChatPeek({
  locale,
  timezone = 'Asia/Jakarta',
  embedded = false,
}: ChatPeekProps) {
  const t = createTranslator(locale);
  const [data, setData] = useState<PeekResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const loadPeek = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(false);
    try {
      const response = await fetch('/api/peek', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!response.ok) {
        throw new Error(`Peek HTTP ${response.status}`);
      }
      const raw: unknown = await response.json();
      const parsed = PeekResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error('Invalid peek payload');
      }
      setData(parsed.data);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadPeek(controller.signal);
    return () => controller.abort();
  }, [loadPeek]);

  return (
    <section
      class={embedded ? 'peek-panel peek-panel--embedded' : 'peek-panel'}
      aria-label={t('peek.heading')}
    >
      <div class="peek-header">
        <p class="peek-note">{t('peek.note')}</p>
        {data ? (
          <span class="peek-count-badge">
            {t('peek.recentCount', { count: data.recentCount10m })}
          </span>
        ) : null}
      </div>

      {loading && !data ? (
        <div class="peek-state" role="status" aria-live="polite">
          <p>{t('peek.loading')}</p>
        </div>
      ) : null}

      {!loading && error && !data ? (
        <div class="peek-state peek-state--error" role="alert">
          <p>{t('state.unavailable')}</p>
          <button
            type="button"
            class="peek-retry-btn"
            onClick={() => {
              void loadPeek();
            }}
          >
            {t('peek.retry')}
          </button>
        </div>
      ) : null}

      {data && data.stale ? (
        <p class="peek-stale-note" role="status">
          {t('state.outdated', { n: minutesSince(data.updatedAt) })}
        </p>
      ) : null}

      {data && data.bubbles.length === 0 ? <p class="peek-state">{t('peek.empty')}</p> : null}

      {data && data.bubbles.length > 0 ? (
        <ul class="peek-list">
          {data.bubbles.map((bubble) =>
            renderBubble(bubble, locale, timezone, t('peek.blurredLabel')),
          )}
        </ul>
      ) : null}
    </section>
  );
}
