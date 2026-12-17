import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ExpressionsResponseSchema,
  type ExpressionEmoji,
  type ExpressionSticker,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface ExpressionGalleryProps {
  locale: Locale;
}

type FilterMode = 'all' | 'emojis' | 'stickers';

type LoadState =
  | { status: 'loading' }
  | {
      status: 'ready';
      emojis: ExpressionEmoji[];
      stickers: ExpressionSticker[];
      updatedAt: string;
      stale: boolean;
    }
  | { status: 'error' };

/**
 * Server expression gallery island (T-054 / D10):
 * Lists guild custom emojis and stickers with search, filter chips, and accessible
 * copy-shortcode confirmation via an `aria-live="polite"` status region.
 */
export default function ExpressionGallery({ locale }: ExpressionGalleryProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [liveNotice, setLiveNotice] = useState('');
  const copyTimerRef = useRef<number | null>(null);

  const loadExpressions = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const response = await fetch('/api/expressions', {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        setState({ status: 'error' });
        return;
      }
      const parsed = ExpressionsResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        setState({ status: 'error' });
        return;
      }
      setState({
        status: 'ready',
        emojis: parsed.data.emojis,
        stickers: parsed.data.stickers,
        updatedAt: parsed.data.updatedAt,
        stale: parsed.data.stale,
      });
    } catch {
      setState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void loadExpressions();
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [loadExpressions]);

  const handleCopy = useCallback(
    async (id: string, shortcode: string) => {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(shortcode);
          setCopiedId(id);
          setLiveNotice(t('expressions.copiedNotice', { shortcode }));
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedId(null);
          }, 2500);
          return;
        }
      } catch {
        // Fall through to honest manual-copy notice when clipboard permission is denied.
      }
      setCopiedId(null);
      setLiveNotice(t('expressions.copyFailedNotice', { shortcode }));
    },
    [t],
  );

  const normalizedQuery = query.trim().toLowerCase();

  const filteredEmojis = useMemo(() => {
    if (state.status !== 'ready' || filter === 'stickers') {
      return [];
    }
    if (!normalizedQuery) {
      return state.emojis;
    }
    return state.emojis.filter(
      (item) =>
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.shortcode.toLowerCase().includes(normalizedQuery),
    );
  }, [state, filter, normalizedQuery]);

  const filteredStickers = useMemo(() => {
    if (state.status !== 'ready' || filter === 'emojis') {
      return [];
    }
    if (!normalizedQuery) {
      return state.stickers;
    }
    return state.stickers.filter(
      (item) =>
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.shortcode.toLowerCase().includes(normalizedQuery) ||
        (item.description?.toLowerCase().includes(normalizedQuery) ?? false),
    );
  }, [state, filter, normalizedQuery]);

  if (state.status === 'loading') {
    return (
      <div class="expr-grid" role="status" aria-busy="true" aria-label={t('expressions.loading')}>
        <div class="expr-skeleton" />
        <div class="expr-skeleton" />
        <div class="expr-skeleton" />
        <div class="expr-skeleton" />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div class="hub-state-box" role="status">
        <p class="hub-state-text">{t('state.unavailable')}</p>
        <button
          type="button"
          class="btn btn-secondary"
          onClick={() => {
            void loadExpressions();
          }}
        >
          {t('expressions.retry')}
        </button>
      </div>
    );
  }

  const totalCount = state.emojis.length + state.stickers.length;
  if (totalCount === 0) {
    return (
      <div class="hub-state-box" role="status">
        <p class="hub-state-text">{t('expressions.empty')}</p>
      </div>
    );
  }

  const minutesAgo = Math.max(
    1,
    Math.round((Date.now() - new Date(state.updatedAt).getTime()) / 60_000),
  );
  const hasVisibleItems = filteredEmojis.length > 0 || filteredStickers.length > 0;

  return (
    <div class="hub-board">
      {state.stale && (
        <p class="hub-stale-notice" role="status">
          {t('state.outdated', { n: minutesAgo })}
        </p>
      )}

      <div class="hub-toolbar">
        <div class="hub-search-field">
          <label class="hub-search-label" htmlFor="expressions-search-input">
            {t('expressions.searchLabel')}
          </label>
          <input
            id="expressions-search-input"
            type="search"
            class="input"
            value={query}
            placeholder={t('expressions.searchPlaceholder')}
            onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <div class="hub-filter-group" role="group" aria-label={t('expressions.heading')}>
          <button
            type="button"
            class="hub-filter-chip"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            {t('expressions.filterAll', { count: totalCount })}
          </button>
          <button
            type="button"
            class="hub-filter-chip"
            aria-pressed={filter === 'emojis'}
            onClick={() => setFilter('emojis')}
          >
            {t('expressions.filterEmojis', { count: state.emojis.length })}
          </button>
          <button
            type="button"
            class="hub-filter-chip"
            aria-pressed={filter === 'stickers'}
            onClick={() => setFilter('stickers')}
          >
            {t('expressions.filterStickers', { count: state.stickers.length })}
          </button>
        </div>
      </div>

      <div aria-live="polite" aria-atomic="true">
        {liveNotice && <p class="hub-live-toast">{liveNotice}</p>}
      </div>

      {!hasVisibleItems ? (
        <div class="hub-state-box" role="status">
          <p class="hub-state-text">{t('expressions.noMatch')}</p>
        </div>
      ) : (
        <>
          {filteredEmojis.length > 0 && (
            <section class="expr-section" aria-labelledby="expr-emojis-heading">
              <h2 id="expr-emojis-heading" class="expr-section-title">
                {t('expressions.emojisHeading')}
              </h2>
              <div class="expr-grid">
                {filteredEmojis.map((emoji) => {
                  const isCopied = copiedId === `emoji:${emoji.id}`;
                  return (
                    <article key={emoji.id} class="expr-card">
                      <div class="expr-media">
                        <img
                          src={emoji.imageUrl}
                          alt={emoji.name}
                          width="64"
                          height="64"
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                      <h3 class="expr-name">{emoji.name}</h3>
                      <p class="expr-shortcode">{emoji.shortcode}</p>
                      {emoji.animated && (
                        <div class="expr-meta-row">
                          <span class="expr-badge">{t('expressions.animatedBadge')}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        class="expr-copy-btn"
                        data-copied={isCopied ? 'true' : undefined}
                        aria-label={t('expressions.copyAria', { shortcode: emoji.shortcode })}
                        onClick={() => {
                          void handleCopy(`emoji:${emoji.id}`, emoji.shortcode);
                        }}
                      >
                        {isCopied ? t('expressions.copiedBtn') : t('expressions.copyBtn')}
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {filteredStickers.length > 0 && (
            <section class="expr-section" aria-labelledby="expr-stickers-heading">
              <h2 id="expr-stickers-heading" class="expr-section-title">
                {t('expressions.stickersHeading')}
              </h2>
              <div class="expr-grid expr-grid-stickers">
                {filteredStickers.map((sticker) => {
                  const isCopied = copiedId === `sticker:${sticker.id}`;
                  return (
                    <article key={sticker.id} class="expr-card">
                      <div class="expr-media expr-media-sticker">
                        {sticker.imageUrl ? (
                          <img
                            src={sticker.imageUrl}
                            alt={sticker.name}
                            width="96"
                            height="96"
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <span class="expr-lottie-fallback">{t('expressions.lottieLabel')}</span>
                        )}
                      </div>
                      <h3 class="expr-name">{sticker.name}</h3>
                      <p class="expr-shortcode">{sticker.shortcode}</p>
                      {sticker.description && <p class="expr-desc">{sticker.description}</p>}
                      <div class="expr-meta-row">
                        <span class="expr-badge">{sticker.format.toUpperCase()}</span>
                      </div>
                      <button
                        type="button"
                        class="expr-copy-btn"
                        data-copied={isCopied ? 'true' : undefined}
                        aria-label={t('expressions.copyAria', { shortcode: sticker.shortcode })}
                        onClick={() => {
                          void handleCopy(`sticker:${sticker.id}`, sticker.shortcode);
                        }}
                      >
                        {isCopied ? t('expressions.copiedBtn') : t('expressions.copyBtn')}
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
