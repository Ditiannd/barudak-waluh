import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  EventsResponseSchema,
  HourlyStatsResponseSchema,
  StageStatusResponseSchema,
  aggregateLiveGames,
  matchLanyardUserId,
  resolveGameIconUrl,
  transformWidgetSnapshot,
  type EventsResponse,
  type HourlyStatsResponse,
  type LanyardSong,
  type LiveWidgetSnapshot,
  type StageStatusResponse,
  type WidgetMemberView,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import { fetchDetectableGameIcons, fetchLanyardSongs } from '../lib/presence-client';

export interface StatusPanelProps {
  guildId: string;
  inviteUrl: string;
  hiddenMembers: readonly string[];
  lanyardUsers?: Readonly<Record<string, string>>;
  gameIconOverrides?: Readonly<Record<string, string>>;
  timezone?: string;
  locale?: Locale;
}

type LiveTabId = 'voice' | 'game' | 'event' | 'hours';

const LIVE_TABS: readonly { id: LiveTabId; labelKey: MessageKey }[] = [
  { id: 'voice', labelKey: 'live.tab.voice' },
  { id: 'game', labelKey: 'live.tab.game' },
  { id: 'event', labelKey: 'live.tab.event' },
  { id: 'hours', labelKey: 'live.tab.hours' },
];

const POLL_INTERVAL_MS = 60_000;
const EVENTS_POLL_INTERVAL_MS = 300_000;
const LANYARD_POLL_INTERVAL_MS = 20_000;
const MAX_MINI_AVATARS = 4;
const EMPTY_RECORD: Readonly<Record<string, string>> = {};

const STATUS_LABEL_KEY: Record<WidgetMemberView['status'], MessageKey> = {
  online: 'live.status.online',
  idle: 'live.status.idle',
  dnd: 'live.status.dnd',
  offline: 'live.status.offline',
};

type PanelState =
  | { kind: 'loading' }
  | { kind: 'ready'; snapshot: LiveWidgetSnapshot; stale: boolean }
  | { kind: 'unavailable' };

type EventsState =
  { kind: 'loading' } | { kind: 'ready'; data: EventsResponse } | { kind: 'unavailable' };

type HoursState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; data: HourlyStatsResponse }
  | { kind: 'unavailable' };

function padHour(hour: number): string {
  return String(hour).padStart(2, '0');
}

function getInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

function getMinutesSince(isoTime: string): number {
  const diffMs = Math.max(0, Date.now() - Date.parse(isoTime));
  return Math.max(1, Math.round(diffMs / 60_000));
}

function formatEventTime(isoTime: string, locale: Locale, timezone: string): string {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) {
    return isoTime;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function isJoinToCreateChannel(name: string): boolean {
  return name.trim().toLowerCase().includes('join to create');
}

function MemberAvatar({ member }: { member: WidgetMemberView }) {
  if (member.avatarUrl) {
    return <img class="mini-avatar" src={member.avatarUrl} alt="" loading="lazy" />;
  }
  return (
    <span class="mini-avatar-fallback" aria-hidden="true">
      {getInitial(member.name)}
    </span>
  );
}

function GameFallbackGlyph() {
  return (
    <svg
      class="game-fallback-icon"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <rect x="2" y="6" width="20" height="12" rx="4" />
      <path d="M6 12h4M8 10v4" />
      <circle cx="15.5" cy="11" r="1" fill="currentColor" />
      <circle cx="18" cy="13" r="1" fill="currentColor" />
    </svg>
  );
}

function EqualizerBars() {
  return (
    <span class="eq-bars" aria-hidden="true">
      <span class="eq-bar" />
      <span class="eq-bar" />
      <span class="eq-bar" />
    </span>
  );
}

export default function StatusPanel({
  guildId,
  inviteUrl,
  hiddenMembers,
  lanyardUsers = EMPTY_RECORD,
  gameIconOverrides = EMPTY_RECORD,
  timezone = 'Asia/Jakarta',
  locale = 'id',
}: StatusPanelProps) {
  const t = createTranslator(locale);
  const [activeTab, setActiveTab] = useState<LiveTabId>('voice');
  const [swapTick, setSwapTick] = useState(0);
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
  const [eventsState, setEventsState] = useState<EventsState>({ kind: 'loading' });
  const [hoursState, setHoursState] = useState<HoursState>({ kind: 'idle' });
  const [stageState, setStageState] = useState<StageStatusResponse | null>(null);
  const [gameIcons, setGameIcons] = useState<Map<string, string>>(() => new Map());
  const [lanyardSongs, setLanyardSongs] = useState<Map<string, LanyardSong>>(() => new Map());
  const lastSnapshotRef = useRef<LiveWidgetSnapshot | null>(null);
  const lastEventsRef = useRef<EventsResponse | null>(null);
  const lastFetchAtRef = useRef<number>(0);
  const tabRefs = useRef<Partial<Record<LiveTabId, HTMLButtonElement | null>>>({});

  const loadWidget = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch(`https://discord.com/api/guilds/${guildId}/widget.json`, {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        });
        if (!response.ok) {
          throw new Error(`Widget HTTP ${response.status}`);
        }
        const raw: unknown = await response.json();
        const snapshot = transformWidgetSnapshot(raw, hiddenMembers, new Date());
        lastSnapshotRef.current = snapshot;
        lastFetchAtRef.current = Date.now();
        setState({ kind: 'ready', snapshot, stale: false });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('bw:live-status', {
              detail: { onlineCount: snapshot.onlineHumans },
            }),
          );
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        if (lastSnapshotRef.current) {
          setState({ kind: 'ready', snapshot: lastSnapshotRef.current, stale: true });
        } else {
          setState({ kind: 'unavailable' });
        }
      }
    },
    [guildId, hiddenMembers],
  );

  const loadEvents = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/events', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!response.ok) {
        throw new Error(`Events HTTP ${response.status}`);
      }
      const raw: unknown = await response.json();
      const parsed = EventsResponseSchema.parse(raw);
      lastEventsRef.current = parsed;
      setEventsState({ kind: 'ready', data: parsed });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      if (lastEventsRef.current) {
        setEventsState({
          kind: 'ready',
          data: { ...lastEventsRef.current, stale: true },
        });
      } else {
        setEventsState({ kind: 'unavailable' });
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadWidget(controller.signal);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadWidget(controller.signal);
      }
    }, POLL_INTERVAL_MS);

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastFetchAtRef.current >= POLL_INTERVAL_MS
      ) {
        void loadWidget(controller.signal);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadWidget]);

  const loadStage = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/stage', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!response.ok) {
        return;
      }
      const raw: unknown = await response.json();
      const parsed = StageStatusResponseSchema.safeParse(raw);
      if (parsed.success) {
        setStageState(parsed.data);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      // Keep the live stage badge hidden when stage status is unavailable (R15).
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadStage(controller.signal);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadStage(controller.signal);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [loadStage]);

  useEffect(() => {
    if (activeTab !== 'event') {
      return;
    }
    const controller = new AbortController();
    void loadEvents(controller.signal);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadEvents(controller.signal);
      }
    }, EVENTS_POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeTab, loadEvents]);

  const loadHours = useCallback(async (signal?: AbortSignal) => {
    setHoursState((prev) => (prev.kind === 'ready' ? prev : { kind: 'loading' }));
    try {
      const response = await fetch('/api/stats/hours', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!response.ok) {
        throw new Error(`Stats hours HTTP ${response.status}`);
      }
      const raw: unknown = await response.json();
      const parsed = HourlyStatsResponseSchema.parse(raw);
      setHoursState({ kind: 'ready', data: parsed });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      setHoursState({ kind: 'unavailable' });
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'hours') {
      return;
    }
    const controller = new AbortController();
    void loadHours(controller.signal);
    return () => controller.abort();
  }, [activeTab, loadHours]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchDetectableGameIcons({ signal: controller.signal }).then((icons) => {
      if (!controller.signal.aborted && icons.size > 0) {
        setGameIcons(icons);
      }
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (Object.keys(lanyardUsers).length === 0) {
      return;
    }
    const controller = new AbortController();
    const loadSongs = () => {
      void fetchLanyardSongs(lanyardUsers, { signal: controller.signal }).then((songs) => {
        if (!controller.signal.aborted) {
          setLanyardSongs(songs);
        }
      });
    };
    loadSongs();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadSongs();
      }
    }, LANYARD_POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [lanyardUsers]);

  function selectTab(nextTab: LiveTabId) {
    if (nextTab === activeTab) {
      return;
    }
    setActiveTab(nextTab);
    setSwapTick((prev) => prev + 1);
  }

  function handleTabKeyDown(event: KeyboardEvent, currentIndex: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % LIVE_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + LIVE_TABS.length) % LIVE_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = LIVE_TABS.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const targetTab = LIVE_TABS[nextIndex];
    if (targetTab) {
      selectTab(targetTab.id);
      tabRefs.current[targetTab.id]?.focus();
    }
  }

  const swapClass = swapTick === 0 ? '' : swapTick % 2 === 1 ? 'live-swap-a' : 'live-swap-b';
  const liveGames = state.kind === 'ready' ? aggregateLiveGames(state.snapshot.members) : [];

  return (
    <div class="status-panel">
      <div class="status-header">
        <div>
          <h2>{t('live.heading')}</h2>
          <p>{t('live.sub')}</p>
        </div>
        <a class="btn btn-primary" href={inviteUrl} target="_blank" rel="noopener noreferrer">
          {t('nav.join')}
        </a>
      </div>

      {stageState?.active && (
        <div
          class="stage-live-banner"
          role="status"
          aria-live="polite"
          aria-label={
            stageState.topic
              ? t('live.stage.ariaLabel', { topic: stageState.topic })
              : t('live.stage.ariaLabelNoTopic')
          }
        >
          <span class="stage-live-pill">
            <span class="stage-live-dot" aria-hidden="true" />
            <span>{t('live.stage.badge')}</span>
          </span>
          {stageState.topic && <span class="stage-live-topic">{stageState.topic}</span>}
        </div>
      )}

      <div class="live-toolbar">
        <div class="live-tablist" role="tablist" aria-label={t('live.tabsLabel')}>
          {LIVE_TABS.map((tab, index) => {
            const isSelected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`live-tab-${tab.id}`}
                type="button"
                role="tab"
                class={`live-tab-btn${isSelected ? ' is-active' : ''}`}
                aria-selected={isSelected}
                aria-controls={`live-panel-${tab.id}`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => selectTab(tab.id)}
                onKeyDown={(ev) => handleTabKeyDown(ev, index)}
              >
                {t(tab.labelKey)}
              </button>
            );
          })}
        </div>

        {state.kind === 'ready' && (
          <div class="status-count" aria-live="polite">
            <span class="status-live-dot" aria-hidden="true" />
            <span>{t('hero.onlineLine', { n: state.snapshot.onlineHumans })}</span>
          </div>
        )}
      </div>

      {activeTab === 'voice' && (
        <div
          id="live-panel-voice"
          role="tabpanel"
          aria-labelledby="live-tab-voice"
          class={`live-tabpanel ${swapClass}`.trim()}
        >
          {state.kind === 'loading' && (
            <div class="card" role="status" aria-label={t('live.loadingLabel')}>
              <div class="skeleton-stack">
                <div class="skeleton-line" />
                <div class="skeleton-line" />
                <div class="skeleton-line" />
              </div>
            </div>
          )}

          {state.kind === 'unavailable' && (
            <div class="card status-error-card" role="status">
              <p>{t('state.unavailable')}</p>
              <button type="button" class="btn btn-secondary" onClick={() => void loadWidget()}>
                {t('live.retry')}
              </button>
            </div>
          )}

          {state.kind === 'ready' && (
            <>
              {state.stale && (
                <div class="status-stale-banner" role="status">
                  <span>
                    {t('state.outdated', { n: getMinutesSince(state.snapshot.fetchedAt) })}
                  </span>
                  <button type="button" class="btn btn-secondary" onClick={() => void loadWidget()}>
                    {t('live.retry')}
                  </button>
                </div>
              )}

              <div class="status-grid">
                <article class="card">
                  <h3>{t('live.tab.voice')}</h3>
                  {state.snapshot.voiceChannels.length === 0 ? (
                    <p class="status-empty">{t('live.emptyVoice')}</p>
                  ) : (
                    <ul class="status-list">
                      {state.snapshot.voiceChannels.map((channel) => {
                        const visible = channel.members.slice(0, MAX_MINI_AVATARS);
                        const extra = Math.max(0, channel.members.length - MAX_MINI_AVATARS);
                        const isBusy = channel.members.length > 0;
                        const isJtc = !isBusy && isJoinToCreateChannel(channel.name);
                        const badgeClass = isBusy
                          ? 'live-badge live-badge-busy'
                          : isJtc
                            ? 'live-badge live-badge-open'
                            : 'live-badge live-badge-quiet';
                        const badgeText = isBusy
                          ? t('live.badge.busy')
                          : isJtc
                            ? t('live.badge.open')
                            : t('live.badge.quiet');
                        return (
                          <li class="voice-row" key={channel.id}>
                            <div class="voice-main">
                              <div class="voice-title-line">
                                <span class="voice-name">{channel.name}</span>
                                <span class={badgeClass}>
                                  {isBusy && <EqualizerBars />}
                                  <span>{badgeText}</span>
                                </span>
                              </div>
                              <div class="voice-meta">
                                {isBusy
                                  ? t('live.inRoom', { n: channel.members.length })
                                  : isJtc
                                    ? t('live.joinToCreateHint')
                                    : t('live.emptyRoom')}
                              </div>
                            </div>
                            {isBusy && (
                              <div class="avatar-stack">
                                {visible.map((member) => (
                                  <span key={member.id} title={member.name}>
                                    <MemberAvatar member={member} />
                                  </span>
                                ))}
                                {extra > 0 && <span class="mini-avatar-fallback">+{extra}</span>}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </article>

                <article class="card">
                  <h3>{t('live.membersTitle')}</h3>
                  {state.snapshot.members.length === 0 ? (
                    <p class="status-empty">{t('live.emptyMembers')}</p>
                  ) : (
                    <ul class="status-list">
                      {state.snapshot.members.map((member) => {
                        const gameIconUrl = member.gameName
                          ? resolveGameIconUrl(member.gameName, {
                              detectableMap: gameIcons,
                              manualOverrides: gameIconOverrides,
                            })
                          : null;
                        const lanyardId = matchLanyardUserId(member.name, lanyardUsers);
                        const song = lanyardId ? lanyardSongs.get(lanyardId) : undefined;
                        return (
                          <li class="member-row" key={member.id}>
                            <MemberAvatar member={member} />
                            <div class="member-info">
                              <span class="member-name">{member.name}</span>
                              {member.gameName && (
                                <span class="member-game game-row">
                                  {gameIconUrl ? (
                                    <img
                                      class="game-icon"
                                      src={gameIconUrl}
                                      alt=""
                                      loading="lazy"
                                    />
                                  ) : (
                                    <GameFallbackGlyph />
                                  )}
                                  <span>{t('live.playing', { game: member.gameName })}</span>
                                </span>
                              )}
                              {song && (
                                <span class="member-song song-row">
                                  <EqualizerBars />
                                  <span>
                                    {t('live.listening', {
                                      title: song.title,
                                      artist: song.artist,
                                    })}
                                  </span>
                                </span>
                              )}
                            </div>
                            <span class="member-status-badge">
                              <span
                                class={`status-dot status-dot-${member.status}`}
                                aria-hidden="true"
                              />
                              <span>{t(STATUS_LABEL_KEY[member.status])}</span>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </article>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'game' && (
        <div
          id="live-panel-game"
          role="tabpanel"
          aria-labelledby="live-tab-game"
          class={`live-tabpanel ${swapClass}`.trim()}
        >
          {state.kind === 'loading' && (
            <div class="card" role="status" aria-label={t('live.loadingLabel')}>
              <div class="skeleton-stack">
                <div class="skeleton-line" />
                <div class="skeleton-line" />
              </div>
            </div>
          )}

          {state.kind === 'unavailable' && (
            <div class="card status-error-card" role="status">
              <p>{t('state.unavailable')}</p>
              <button type="button" class="btn btn-secondary" onClick={() => void loadWidget()}>
                {t('live.retry')}
              </button>
            </div>
          )}

          {state.kind === 'ready' && (
            <article class="card">
              <h3>{t('live.tab.game')}</h3>
              {liveGames.length === 0 ? (
                <p class="status-empty">{t('live.emptyGames')}</p>
              ) : (
                <ul class="status-list">
                  {liveGames.map((game) => {
                    const iconUrl = resolveGameIconUrl(game.name, {
                      detectableMap: gameIcons,
                      manualOverrides: gameIconOverrides,
                    });
                    const visiblePlayers = game.players.slice(0, MAX_MINI_AVATARS);
                    const extra = Math.max(0, game.players.length - MAX_MINI_AVATARS);
                    return (
                      <li class="voice-row" key={game.name}>
                        <div class="voice-main">
                          <div class="voice-title-line">
                            {iconUrl ? (
                              <img class="game-icon" src={iconUrl} alt="" loading="lazy" />
                            ) : (
                              <GameFallbackGlyph />
                            )}
                            <span class="voice-name">{game.name}</span>
                            <span class="live-badge live-badge-playing">
                              {t('live.badge.playing')}
                            </span>
                          </div>
                          <div class="voice-meta">
                            {t('live.playersCount', { n: game.playerCount })}
                          </div>
                        </div>
                        <div class="avatar-stack">
                          {visiblePlayers.map((player) => (
                            <span key={player.id} title={player.name}>
                              <MemberAvatar member={player} />
                            </span>
                          ))}
                          {extra > 0 && <span class="mini-avatar-fallback">+{extra}</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </article>
          )}
        </div>
      )}

      {activeTab === 'event' && (
        <div
          id="live-panel-event"
          role="tabpanel"
          aria-labelledby="live-tab-event"
          class={`live-tabpanel ${swapClass}`.trim()}
        >
          {eventsState.kind === 'loading' && (
            <div class="card" role="status" aria-label={t('live.loadingLabel')}>
              <div class="skeleton-stack">
                <div class="skeleton-line" />
                <div class="skeleton-line" />
              </div>
            </div>
          )}

          {eventsState.kind === 'unavailable' && (
            <div class="card status-error-card" role="status">
              <p>{t('state.unavailable')}</p>
              <button type="button" class="btn btn-secondary" onClick={() => void loadEvents()}>
                {t('live.retry')}
              </button>
            </div>
          )}

          {eventsState.kind === 'ready' && (
            <article class="card">
              <h3>{t('events.heading')}</h3>
              {eventsState.data.stale && (
                <div class="status-stale-banner" role="status">
                  <span>
                    {t('state.outdated', { n: getMinutesSince(eventsState.data.updatedAt) })}
                  </span>
                  <button type="button" class="btn btn-secondary" onClick={() => void loadEvents()}>
                    {t('live.retry')}
                  </button>
                </div>
              )}

              {eventsState.data.events.length === 0 ? (
                <p class="status-empty">{t('events.empty')}</p>
              ) : (
                <ul class="status-list">
                  {eventsState.data.events.map((ev) => (
                    <li class="event-row" key={ev.id}>
                      <div class="voice-title-line">
                        <span class="voice-name">{ev.name}</span>
                        <span
                          class={
                            ev.status === 'active'
                              ? 'live-badge live-badge-busy'
                              : 'live-badge live-badge-open'
                          }
                        >
                          {ev.status === 'active' ? t('live.badge.liveNow') : t('live.badge.soon')}
                        </span>
                      </div>
                      <div class="voice-meta">
                        {formatEventTime(ev.scheduledStartTime, locale, timezone)}
                        {ev.location ? ` · ${ev.location}` : ''}
                        {ev.userCount > 0
                          ? ` · ${t('live.eventsInterested', { n: ev.userCount })}`
                          : ''}
                      </div>
                      {ev.description && <p class="event-desc">{ev.description}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </article>
          )}
        </div>
      )}

      {activeTab === 'hours' && (
        <div
          id="live-panel-hours"
          role="tabpanel"
          aria-labelledby="live-tab-hours"
          class={`live-tabpanel ${swapClass}`.trim()}
        >
          {hoursState.kind === 'ready' && hoursState.data.ready ? (
            <article class="card hours-card">
              <h3>{t('live.tab.hours')}</h3>
              {hoursState.data.busiestWindow ? (
                <p class="hours-hint">
                  {t('live.hoursHint', {
                    start: padHour(hoursState.data.busiestWindow.startHour),
                    end: padHour(hoursState.data.busiestWindow.endHour),
                  })}
                </p>
              ) : null}
              <ul class="hours-chart" aria-label={t('live.tab.hours')}>
                {hoursState.data.hours.map((pt) => (
                  <li key={pt.hour} class="hours-col">
                    <span class="hours-track" aria-hidden="true">
                      <span
                        class={`hours-bar hours-bar-h${pt.heightLevel}${pt.isPeak ? ' hours-bar--peak' : ''}`}
                      />
                    </span>
                    <span class="hours-label">{padHour(pt.hour)}</span>
                  </li>
                ))}
              </ul>
              <p class="voice-meta">{t('live.hoursNote')}</p>
            </article>
          ) : (
            <div class="card status-empty" role="status">
              <h3>{t('live.tab.hours')}</h3>
              <p>{t('live.hoursNotEnough')}</p>
              <p class="voice-meta">{t('live.hoursNote')}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
