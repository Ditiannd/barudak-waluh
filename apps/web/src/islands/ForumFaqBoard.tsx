import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import {
  ForumFaqResponseSchema,
  type ForumFaqTag,
  type ForumFaqThread,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface ForumFaqBoardProps {
  locale: Locale;
  timezone: string;
  inviteUrl: string;
}

type LoadState =
  | { status: 'loading' }
  | {
      status: 'ready';
      configured: boolean;
      threads: ForumFaqThread[];
      availableTags: ForumFaqTag[];
      updatedAt: string;
      stale: boolean;
    }
  | { status: 'error' };

function formatThreadDate(iso: string | null, locale: Locale, timezone: string): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'id-ID', {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * Discord Forum FAQ board island (T-054 / D6):
 * Renders sanitized active and archived public forum threads with first-post excerpts and tags.
 * All Discord-originated text renders strictly via JSX text nodes (zero innerHTML, R6).
 */
export default function ForumFaqBoard({ locale, timezone, inviteUrl }: ForumFaqBoardProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [selectedTagId, setSelectedTagId] = useState<string>('all');
  const [query, setQuery] = useState('');

  const loadFaq = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const response = await fetch('/api/forum-faq', {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        setState({ status: 'error' });
        return;
      }
      const parsed = ForumFaqResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        setState({ status: 'error' });
        return;
      }
      setState({
        status: 'ready',
        configured: parsed.data.configured,
        threads: parsed.data.threads,
        availableTags: parsed.data.availableTags,
        updatedAt: parsed.data.updatedAt,
        stale: parsed.data.stale,
      });
    } catch {
      setState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void loadFaq();
  }, [loadFaq]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredThreads = useMemo(() => {
    if (state.status !== 'ready') {
      return [];
    }
    return state.threads.filter((thread) => {
      if (selectedTagId !== 'all' && !thread.tags.some((tag) => tag.id === selectedTagId)) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      return (
        thread.title.toLowerCase().includes(normalizedQuery) ||
        (thread.excerpt?.toLowerCase().includes(normalizedQuery) ?? false) ||
        thread.tags.some((tag) => tag.name.toLowerCase().includes(normalizedQuery))
      );
    });
  }, [state, selectedTagId, normalizedQuery]);

  const homeFaqHref = locale === 'en' ? '/en#faq' : '/#faq';

  if (state.status === 'loading') {
    return (
      <div class="faq-forum-list" role="status" aria-busy="true" aria-label={t('forumFaq.loading')}>
        <div class="faq-skeleton" />
        <div class="faq-skeleton" />
        <div class="faq-skeleton" />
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
            void loadFaq();
          }}
        >
          {t('forumFaq.retry')}
        </button>
      </div>
    );
  }

  if (!state.configured) {
    return (
      <div class="hub-state-box" role="status">
        <h2 class="hub-state-title">{t('forumFaq.unconfiguredTitle')}</h2>
        <p class="hub-state-text">{t('forumFaq.unconfiguredBody')}</p>
        <div class="hub-state-actions">
          <a class="btn btn-secondary" href={homeFaqHref}>
            {t('forumFaq.openHomeFaq')}
          </a>
          <a class="btn btn-primary" href={inviteUrl} target="_blank" rel="noopener noreferrer">
            {t('forumFaq.openDiscord')}
          </a>
        </div>
      </div>
    );
  }

  if (state.threads.length === 0) {
    return (
      <div class="hub-state-box" role="status">
        <p class="hub-state-text">{t('forumFaq.empty')}</p>
        <div class="hub-state-actions">
          <a class="btn btn-secondary" href={homeFaqHref}>
            {t('forumFaq.openHomeFaq')}
          </a>
        </div>
      </div>
    );
  }

  const minutesAgo = Math.max(
    1,
    Math.round((Date.now() - new Date(state.updatedAt).getTime()) / 60_000),
  );

  return (
    <div class="hub-board">
      {state.stale && (
        <p class="hub-stale-notice" role="status">
          {t('state.outdated', { n: minutesAgo })}
        </p>
      )}

      <div class="hub-toolbar">
        <div class="hub-search-field">
          <label class="hub-search-label" htmlFor="forum-faq-search-input">
            {t('forumFaq.searchLabel')}
          </label>
          <input
            id="forum-faq-search-input"
            type="search"
            class="input"
            value={query}
            placeholder={t('forumFaq.searchPlaceholder')}
            onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
          />
        </div>

        {state.availableTags.length > 0 && (
          <div class="hub-filter-group" role="group" aria-label={t('forumFaq.filterAllTags')}>
            <button
              type="button"
              class="hub-filter-chip"
              aria-pressed={selectedTagId === 'all'}
              onClick={() => setSelectedTagId('all')}
            >
              {t('forumFaq.filterAllTags')}
            </button>
            {state.availableTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                class="hub-filter-chip"
                aria-pressed={selectedTagId === tag.id}
                onClick={() => setSelectedTagId(tag.id)}
              >
                {tag.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {filteredThreads.length === 0 ? (
        <div class="hub-state-box" role="status">
          <p class="hub-state-text">{t('forumFaq.noMatch')}</p>
        </div>
      ) : (
        <div class="faq-forum-list">
          {filteredThreads.map((thread) => {
            const formattedDate = formatThreadDate(
              thread.updatedAt ?? thread.createdAt,
              locale,
              timezone,
            );
            return (
              <article key={thread.id} class="faq-forum-card">
                <header class="faq-forum-card-head">
                  <h2 class="faq-forum-title">{thread.title}</h2>
                  <div class="faq-forum-status-row">
                    <span
                      class={
                        thread.archived
                          ? 'faq-status-pill faq-status-archived'
                          : 'faq-status-pill faq-status-active'
                      }
                    >
                      {thread.archived ? t('forumFaq.statusArchived') : t('forumFaq.statusActive')}
                    </span>
                    {thread.locked && (
                      <span class="faq-status-pill faq-status-locked">
                        {t('forumFaq.statusLocked')}
                      </span>
                    )}
                  </div>
                </header>

                {thread.excerpt ? (
                  <p class="faq-forum-excerpt">{thread.excerpt}</p>
                ) : (
                  <p class="faq-forum-excerpt faq-forum-excerpt-muted">{t('forumFaq.noExcerpt')}</p>
                )}

                <footer class="faq-forum-meta">
                  <div class="faq-tag-list">
                    {thread.tags.map((tag) => (
                      <span key={tag.id} class="faq-tag-pill">
                        {tag.name}
                      </span>
                    ))}
                  </div>
                  <div class="faq-meta-stats">
                    {thread.messageCount !== null && (
                      <span>{t('forumFaq.replyCount', { count: thread.messageCount })}</span>
                    )}
                    {formattedDate && (
                      <time dateTime={thread.updatedAt ?? thread.createdAt ?? undefined}>
                        {formattedDate}
                      </time>
                    )}
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
