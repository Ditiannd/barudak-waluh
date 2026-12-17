import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  AuthMeResponseSchema,
  GiveawaysListResponseSchema,
  IdeasListResponseSchema,
  LfgListResponseSchema,
  LiveStreamsResponseSchema,
  MotwStateResponseSchema,
  QuotesResponseSchema,
  ShowcaseListResponseSchema,
  SongsListResponseSchema,
  TodayBirthdaysResponseSchema,
  type AuthMeResponse,
  type GiveawayItem,
  type IdeaItem,
  type IdeaStatus,
  type LfgPostItem,
  type LiveStreamItem,
  type MotwStateResponse,
  type QuotesResponse,
  type ShowcaseItem,
  type SongsListResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import QuoteWall from './QuoteWall';

export interface CommunityHubProps {
  locale: Locale;
  dashboardHref: string;
  timezone?: string;
}

type CommunityTabId = 'mabar' | 'ideas' | 'quotes' | 'motw' | 'giveaways' | 'playlist' | 'showcase';

const TABS: readonly { id: CommunityTabId; labelKey: MessageKey }[] = [
  { id: 'mabar', labelKey: 'community.tab.mabar' },
  { id: 'ideas', labelKey: 'community.tab.ideas' },
  { id: 'quotes', labelKey: 'community.tab.quotes' },
  { id: 'motw', labelKey: 'community.tab.motw' },
  { id: 'giveaways', labelKey: 'community.tab.giveaways' },
  { id: 'playlist', labelKey: 'community.tab.playlist' },
  { id: 'showcase', labelKey: 'community.tab.showcase' },
];

const IDEA_STATUS_KEYS: Record<IdeaStatus, MessageKey> = {
  new: 'ideas.status.new',
  planned: 'ideas.status.planned',
  doing: 'ideas.status.doing',
  done: 'ideas.status.done',
  declined: 'ideas.status.declined',
};

function formatEpochTime(epochSec: number, locale: Locale, timezone: string): string {
  const date = new Date(epochSec * 1000);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(date);
  } catch {
    return '';
  }
}

/**
 * Tabbed public community showcase section (`#komunitas`) mounted on Beranda.
 * Fetches only the active tab's public API on demand and enables CSRF-protected member
 * interactions when signed in. Never fabricates data or placeholders (`R15`).
 */
export default function CommunityHub({
  locale,
  dashboardHref,
  timezone = 'Asia/Jakarta',
}: CommunityHubProps) {
  const t = createTranslator(locale);
  const loginHref = `/auth/login?return_to=${encodeURIComponent(dashboardHref)}`;

  const [activeTab, setActiveTab] = useState<CommunityTabId>('mabar');
  const [swapTick, setSwapTick] = useState(0);
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [birthdayCount, setBirthdayCount] = useState(0);

  const [loadingTab, setLoadingTab] = useState<CommunityTabId | null>(null);
  const [tabError, setTabError] = useState<CommunityTabId | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [lfgPosts, setLfgPosts] = useState<LfgPostItem[] | null>(null);
  const [ideas, setIdeas] = useState<IdeaItem[] | null>(null);
  const [quotesData, setQuotesData] = useState<QuotesResponse | null>(null);
  const [motw, setMotw] = useState<MotwStateResponse | null>(null);
  const [giveaways, setGiveaways] = useState<GiveawayItem[] | null>(null);
  const [songsData, setSongsData] = useState<SongsListResponse | null>(null);
  const [liveStreams, setLiveStreams] = useState<LiveStreamItem[]>([]);
  const [showcase, setShowcase] = useState<ShowcaseItem[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [meRes, bdayRes] = await Promise.all([
          fetch('/api/me', { headers: { Accept: 'application/json' }, signal: controller.signal }),
          fetch('/api/birthdays/today', {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          }),
        ]);
        if (meRes.ok) {
          const parsedMe = AuthMeResponseSchema.safeParse(await meRes.json());
          if (parsedMe.success) {
            setMe(parsedMe.data);
          }
        }
        if (bdayRes.ok) {
          const parsedBday = TodayBirthdaysResponseSchema.safeParse(await bdayRes.json());
          if (parsedBday.success) {
            setBirthdayCount(parsedBday.data.birthdays.length);
          }
        }
      } catch {
        // Ignore abort or unauthenticated state.
      }
    })();
    return () => controller.abort();
  }, []);

  const fetchTabData = useCallback(async (tab: CommunityTabId, signal?: AbortSignal) => {
    setLoadingTab(tab);
    setTabError(null);
    const init: RequestInit = {
      headers: { Accept: 'application/json' },
      signal: signal ?? null,
    };
    try {
      if (tab === 'mabar') {
        const res = await fetch('/api/lfg', init);
        if (!res.ok) throw new Error('lfg');
        const parsed = LfgListResponseSchema.parse(await res.json());
        setLfgPosts(parsed.posts);
      } else if (tab === 'ideas') {
        const res = await fetch('/api/ideas', init);
        if (!res.ok) throw new Error('ideas');
        const parsed = IdeasListResponseSchema.parse(await res.json());
        setIdeas(parsed.ideas);
      } else if (tab === 'quotes') {
        const res = await fetch('/api/quotes', init);
        if (!res.ok) throw new Error('quotes');
        setQuotesData(QuotesResponseSchema.parse(await res.json()));
      } else if (tab === 'motw') {
        const res = await fetch('/api/motw', init);
        if (!res.ok) throw new Error('motw');
        setMotw(MotwStateResponseSchema.parse(await res.json()));
      } else if (tab === 'giveaways') {
        const res = await fetch('/api/giveaways', init);
        if (!res.ok) throw new Error('giveaways');
        const parsed = GiveawaysListResponseSchema.parse(await res.json());
        setGiveaways(parsed.items);
      } else if (tab === 'playlist') {
        const [songsRes, streamsRes] = await Promise.all([
          fetch('/api/songs', init),
          fetch('/api/live/streams', init),
        ]);
        if (!songsRes.ok) throw new Error('songs');
        setSongsData(SongsListResponseSchema.parse(await songsRes.json()));
        if (streamsRes.ok) {
          const parsedStreams = LiveStreamsResponseSchema.safeParse(await streamsRes.json());
          if (parsedStreams.success) {
            setLiveStreams(parsedStreams.data.streams);
          }
        }
      } else {
        const res = await fetch('/api/showcase', init);
        if (!res.ok) throw new Error('showcase');
        const parsed = ShowcaseListResponseSchema.parse(await res.json());
        setShowcase(parsed.items.filter((it) => it.status === 'approved'));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setTabError(tab);
    } finally {
      setLoadingTab((prev) => (prev === tab ? null : prev));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchTabData(activeTab, controller.signal);
    return () => controller.abort();
  }, [activeTab, fetchTabData]);

  const selectTab = (next: CommunityTabId) => {
    if (next === activeTab) {
      return;
    }
    setActiveTab(next);
    setSwapTick((prev) => prev + 1);
  };

  const handleTabKeyDown = (ev: KeyboardEvent, index: number) => {
    let nextIdx: number | null = null;
    if (ev.key === 'ArrowRight') nextIdx = (index + 1) % TABS.length;
    if (ev.key === 'ArrowLeft') nextIdx = (index - 1 + TABS.length) % TABS.length;
    if (ev.key === 'Home') nextIdx = 0;
    if (ev.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx !== null) {
      ev.preventDefault();
      const target = TABS[nextIdx];
      if (target) {
        selectTab(target.id);
        document.getElementById(`comm-tab-${target.id}`)?.focus();
      }
    }
  };

  const runMemberAction = async (
    url: string,
    method: 'POST' | 'DELETE',
    body?: Record<string, unknown>,
  ) => {
    if (!me) {
      return;
    }
    setActionBusy(true);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-CSRF-Token': me.csrfToken,
      };
      const init: RequestInit = { method, headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await fetch(url, init);
      if (res.ok) {
        await fetchTabData(activeTab);
      }
    } finally {
      setActionBusy(false);
    }
  };

  const swapClass = swapTick === 0 ? '' : swapTick % 2 === 1 ? 'comm-swap-a' : 'comm-swap-b';

  const renderMabar = () => {
    if (!lfgPosts) return null;
    if (lfgPosts.length === 0) return <p class="comm-empty">{t('mabar.empty')}</p>;
    return (
      <div class="comm-grid">
        {lfgPosts.slice(0, 6).map((post) => {
          const isFull = post.joinedCount >= post.slots && !post.joinedByMe;
          const timeStr = formatEpochTime(post.startsAt, locale, timezone);
          return (
            <article key={post.id} class="card comm-card">
              <div class="comm-card-top">
                <span class="comm-pill">
                  {t('mabar.slotsBadge', {
                    joined: String(post.joinedCount),
                    slots: String(post.slots),
                  })}
                </span>
                {timeStr ? <span class="comm-meta">{timeStr}</span> : null}
              </div>
              <h3 class="comm-card-title">{post.game}</h3>
              {post.note ? <p class="comm-card-body">{post.note}</p> : null}
              <div class="comm-card-foot">
                {me && post.authorId !== me.user.id ? (
                  <button
                    type="button"
                    class={post.joinedByMe ? 'btn btn-secondary' : 'btn btn-primary'}
                    disabled={actionBusy || isFull}
                    onClick={() =>
                      void runMemberAction(
                        `/api/lfg/${post.id}/join`,
                        post.joinedByMe ? 'DELETE' : 'POST',
                      )
                    }
                  >
                    {post.joinedByMe
                      ? t('mabar.leaveBtn')
                      : isFull
                        ? t('community.mabarFull')
                        : t('mabar.joinBtn')}
                  </button>
                ) : (
                  <a class="btn btn-secondary" href={me ? `${dashboardHref}#mabar` : loginHref}>
                    {me ? t('community.openDashboard') : t('mabar.joinBtn')}
                  </a>
                )}
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  const renderIdeas = () => {
    if (!ideas) return null;
    if (ideas.length === 0) return <p class="comm-empty">{t('ideas.empty')}</p>;
    return (
      <div class="comm-grid">
        {ideas.slice(0, 6).map((idea) => (
          <article key={idea.id} class="card comm-card">
            <div class="comm-card-top">
              <span class="comm-pill">{t(IDEA_STATUS_KEYS[idea.status])}</span>
            </div>
            <h3 class="comm-card-title">{idea.title}</h3>
            <p class="comm-card-body">{idea.body}</p>
            <div class="comm-card-foot">
              {me ? (
                <button
                  type="button"
                  class={idea.votedByMe ? 'btn btn-primary' : 'btn btn-secondary'}
                  aria-pressed={idea.votedByMe}
                  disabled={actionBusy}
                  onClick={() => void runMemberAction(`/api/ideas/${idea.id}/vote`, 'POST')}
                >
                  {t('ideas.voteBtn', { count: String(idea.voteCount) })}
                </button>
              ) : (
                <a class="btn btn-secondary" href={loginHref}>
                  {t('ideas.voteBtn', { count: String(idea.voteCount) })}
                </a>
              )}
            </div>
          </article>
        ))}
      </div>
    );
  };

  const renderMotw = () => {
    if (!motw) return null;
    const statusKey: MessageKey = motw.announced
      ? 'motw.status.announced'
      : motw.votingOpen
        ? 'motw.status.open'
        : 'motw.status.closed';
    return (
      <div class="comm-stack">
        <div class="card comm-card">
          <div class="comm-card-top">
            <span class="comm-pill comm-pill--live">{t(statusKey)}</span>
            <span class="comm-meta">{motw.week}</span>
          </div>
          {motw.announced && motw.winner ? (
            <p class="comm-card-title">
              {t('motw.winnerBanner', { week: motw.winner.week, userId: motw.winner.userId })}
            </p>
          ) : (
            <p class="comm-card-body">{t('motw.hiddenTallyNote')}</p>
          )}
          {motw.nominees.length === 0 ? (
            <p class="comm-muted">{t('motw.empty')}</p>
          ) : (
            <ul class="comm-list">
              {motw.nominees.map((nom) => {
                const isMyVote = motw.myVote === nom.nomineeId;
                return (
                  <li key={nom.nomineeId} class="comm-list-row">
                    <div class="comm-list-copy">
                      <span class="comm-list-title">{nom.nomineeId}</span>
                      <span class="comm-meta">{nom.reason}</span>
                    </div>
                    <div class="comm-list-actions">
                      {nom.voteCount !== null ? (
                        <span class="comm-pill">
                          {t('motw.votesBadge', { count: String(nom.voteCount) })}
                        </span>
                      ) : null}
                      {motw.votingOpen && me && me.user.id !== nom.nomineeId ? (
                        <button
                          type="button"
                          class={isMyVote ? 'btn btn-primary' : 'btn btn-secondary'}
                          disabled={actionBusy}
                          onClick={() =>
                            void runMemberAction('/api/motw/vote', 'POST', {
                              nomineeId: nom.nomineeId,
                            })
                          }
                        >
                          {isMyVote ? t('motw.votedBtn') : t('motw.voteBtn')}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    );
  };

  const renderGiveaways = () => {
    if (!giveaways) return null;
    if (giveaways.length === 0) return <p class="comm-empty">{t('giveaways.empty')}</p>;
    return (
      <div class="comm-grid">
        {giveaways.slice(0, 6).map((item) => (
          <article key={item.id} class="card comm-card">
            <div class="comm-card-top">
              <span class="comm-pill">
                {item.kind === 'giveaway' ? t('giveaways.kind.giveaway') : t('giveaways.kind.poll')}
              </span>
              <span class={`comm-pill${item.status === 'open' ? ' comm-pill--live' : ''}`}>
                {item.status === 'open' ? t('giveaways.status.open') : t('giveaways.status.closed')}
              </span>
            </div>
            <h3 class="comm-card-title">{item.title}</h3>
            <p class="comm-meta">
              {t('giveaways.entrantsCount', { count: String(item.entrantCount) })}
            </p>
            {item.kind === 'poll' && item.options && item.options.length > 0 ? (
              <div class="comm-poll-options">
                {item.options.map((opt) => {
                  const count = item.optionCounts?.[opt] ?? 0;
                  const chosen = item.myChoice === opt;
                  return me && item.status === 'open' ? (
                    <button
                      key={opt}
                      type="button"
                      class={
                        chosen ? 'btn btn-primary comm-poll-btn' : 'btn btn-secondary comm-poll-btn'
                      }
                      disabled={actionBusy}
                      onClick={() =>
                        void runMemberAction(`/api/giveaways/${item.id}/enter`, 'POST', {
                          choice: opt,
                        })
                      }
                    >
                      <span>{opt}</span>
                      <span class="comm-poll-count">{String(count)}</span>
                    </button>
                  ) : (
                    <div key={opt} class="comm-poll-static">
                      <span>{opt}</span>
                      <span class="comm-poll-count">{String(count)}</span>
                    </div>
                  );
                })}
              </div>
            ) : item.status === 'open' ? (
              <div class="comm-card-foot">
                {me ? (
                  <button
                    type="button"
                    class={item.enteredByMe ? 'btn btn-secondary' : 'btn btn-primary'}
                    disabled={actionBusy || item.enteredByMe}
                    onClick={() =>
                      void runMemberAction(`/api/giveaways/${item.id}/enter`, 'POST', {})
                    }
                  >
                    {item.enteredByMe ? t('giveaways.enteredBtn') : t('giveaways.enterBtn')}
                  </button>
                ) : (
                  <a class="btn btn-primary" href={loginHref}>
                    {t('giveaways.enterBtn')}
                  </a>
                )}
              </div>
            ) : null}
            {item.drawResult ? (
              <p class="comm-meta">
                {item.drawResult.winners.length > 0
                  ? t('giveaways.winnersLine', { winners: item.drawResult.winners.join(', ') })
                  : t('giveaways.noWinners')}
              </p>
            ) : null}
          </article>
        ))}
      </div>
    );
  };

  const renderPlaylist = () => {
    if (!songsData) return null;
    return (
      <div class="comm-stack">
        {liveStreams.length > 0 ? (
          <div class="card comm-card">
            <div class="comm-card-top">
              <h3 class="comm-card-title">{t('liveStreams.heading')}</h3>
              <span class="comm-pill comm-pill--live">
                {t('community.liveNowCount', { count: String(liveStreams.length) })}
              </span>
            </div>
            <ul class="comm-list">
              {liveStreams.map((stream) => (
                <li key={stream.userId} class="comm-list-row">
                  <div class="comm-list-copy">
                    <span class="comm-list-title">{stream.displayName}</span>
                    <span class="comm-meta">
                      {stream.details ? `${stream.title} — ${stream.details}` : stream.title}
                    </span>
                  </div>
                  <a
                    class="btn btn-secondary"
                    href={stream.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('liveStreams.watchBtn')}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div class="card comm-card">
          <div class="comm-card-top">
            <h3 class="comm-card-title">{t('playlist.heading')}</h3>
            {songsData.playlistUrl ? (
              <a
                class="btn btn-secondary"
                href={songsData.playlistUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('playlist.openOfficial')}
              </a>
            ) : null}
          </div>
          {songsData.songs.length === 0 ? (
            <p class="comm-muted">{t('playlist.empty')}</p>
          ) : (
            <ol class="comm-list">
              {songsData.songs.slice(0, 10).map((song) => (
                <li key={song.id} class="comm-list-row">
                  <div class="comm-list-copy">
                    <a
                      class="comm-list-title comm-link"
                      href={song.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {song.title}
                    </a>
                    <span class="comm-meta">{song.artist}</span>
                  </div>
                  {me ? (
                    <button
                      type="button"
                      class={song.votedByMe ? 'btn btn-primary' : 'btn btn-secondary'}
                      aria-pressed={song.votedByMe}
                      disabled={actionBusy}
                      onClick={() => void runMemberAction(`/api/songs/${song.id}/vote`, 'POST')}
                    >
                      {t('playlist.voteBtn', { count: String(song.voteCount) })}
                    </button>
                  ) : (
                    <span class="comm-pill">
                      {t('playlist.voteBtn', { count: String(song.voteCount) })}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    );
  };

  const renderShowcase = () => {
    if (!showcase) return null;
    if (showcase.length === 0) return <p class="comm-empty">{t('showcase.empty')}</p>;
    return (
      <div class="comm-grid">
        {showcase.slice(0, 6).map((item) => (
          <article key={item.id} class="card comm-card comm-showcase-card">
            {item.kind === 'image' && item.imageUrl ? (
              <img
                class="comm-showcase-img"
                src={item.imageUrl}
                alt={item.caption || t('showcase.heading')}
                width="640"
                height="360"
                loading="lazy"
                decoding="async"
              />
            ) : null}
            <div class="comm-card-top">
              <span class="comm-pill">
                {item.kind === 'image' ? t('showcase.kind.image') : t('showcase.kind.clip')}
              </span>
            </div>
            {item.caption ? <p class="comm-card-body">{item.caption}</p> : null}
            {item.kind === 'clip' && item.clipUrl ? (
              <div class="comm-card-foot">
                <a
                  class="btn btn-secondary"
                  href={item.clipUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('liveStreams.watchBtn')}
                </a>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    );
  };

  return (
    <div class="comm-wrap">
      <div class="comm-header">
        <div class="comm-header-copy">
          <h2 class="comm-heading">{t('community.heading')}</h2>
          <p class="comm-helper">{t('community.helper')}</p>
        </div>

        <div class="comm-header-aside">
          {birthdayCount > 0 ? (
            <span class="comm-bday-pill" role="status">
              {t('community.birthdaysPill', { count: String(birthdayCount) })}
            </span>
          ) : null}
          <a
            class="btn btn-secondary"
            href={me ? `${dashboardHref}#komunitas-dashboard` : loginHref}
          >
            {me ? t('community.openDashboard') : t('nav.login')}
          </a>
        </div>
      </div>

      <div class="comm-tablist" role="tablist" aria-label={t('community.tabsLabel')}>
        {TABS.map((tab, idx) => {
          const isActive = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              id={`comm-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={`comm-panel-${tab.id}`}
              tabIndex={isActive ? 0 : -1}
              class={`comm-tab-btn${isActive ? ' is-active' : ''}`}
              onClick={() => selectTab(tab.id)}
              onKeyDown={(ev) => handleTabKeyDown(ev, idx)}
            >
              {t(tab.labelKey)}
            </button>
          );
        })}
      </div>

      <div
        id={`comm-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`comm-tab-${activeTab}`}
        class={`comm-tabpanel ${swapClass}`.trim()}
      >
        {activeTab === 'quotes' ? (
          <QuoteWall
            locale={locale}
            quotes={quotesData?.quotes ?? null}
            loading={loadingTab === 'quotes'}
            error={tabError === 'quotes'}
            stale={quotesData?.stale ?? false}
            onRetry={() => void fetchTabData('quotes')}
            timezone={timezone}
          />
        ) : loadingTab === activeTab ? (
          <p class="comm-empty" role="status" aria-live="polite">
            {t('community.loading')}
          </p>
        ) : tabError === activeTab ? (
          <div class="comm-error-box" role="alert">
            <p class="comm-muted">{t('state.unavailable')}</p>
            <button
              type="button"
              class="btn btn-secondary"
              onClick={() => void fetchTabData(activeTab)}
            >
              {t('live.retry')}
            </button>
          </div>
        ) : (
          <>
            {activeTab === 'mabar' && renderMabar()}
            {activeTab === 'ideas' && renderIdeas()}
            {activeTab === 'motw' && renderMotw()}
            {activeTab === 'giveaways' && renderGiveaways()}
            {activeTab === 'playlist' && renderPlaylist()}
            {activeTab === 'showcase' && renderShowcase()}
          </>
        )}
      </div>

      {!me ? <p class="comm-footnote">{t('community.loginPrompt')}</p> : null}
    </div>
  );
}
