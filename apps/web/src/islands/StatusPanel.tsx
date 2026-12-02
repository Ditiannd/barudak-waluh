import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  matchLanyardUserId,
  resolveGameIconUrl,
  transformWidgetSnapshot,
  type LanyardSong,
  type LiveWidgetSnapshot,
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
  locale?: Locale;
}

const POLL_INTERVAL_MS = 60_000;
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

function getInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

function getMinutesSince(isoTime: string): number {
  const diffMs = Math.max(0, Date.now() - Date.parse(isoTime));
  return Math.max(1, Math.round(diffMs / 60_000));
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

export default function StatusPanel({
  guildId,
  inviteUrl,
  hiddenMembers,
  lanyardUsers = EMPTY_RECORD,
  gameIconOverrides = EMPTY_RECORD,
  locale = 'id',
}: StatusPanelProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
  const [gameIcons, setGameIcons] = useState<Map<string, string>>(() => new Map());
  const [lanyardSongs, setLanyardSongs] = useState<Map<string, LanyardSong>>(() => new Map());
  const lastSnapshotRef = useRef<LiveWidgetSnapshot | null>(null);
  const lastFetchAtRef = useRef<number>(0);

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
          <div class="status-count" aria-live="polite">
            <span class="status-live-dot" aria-hidden="true" />
            <span>{t('hero.onlineLine', { n: state.snapshot.onlineHumans })}</span>
          </div>

          {state.stale && (
            <div class="status-stale-banner" role="status">
              <span>{t('state.outdated', { n: getMinutesSince(state.snapshot.fetchedAt) })}</span>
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
                    return (
                      <li class="voice-row" key={channel.id}>
                        <div>
                          <div class="voice-name">{channel.name}</div>
                          <div class="voice-meta">
                            {channel.members.length === 0
                              ? t('live.emptyRoom')
                              : t('live.inRoom', { n: channel.members.length })}
                          </div>
                        </div>
                        {channel.members.length > 0 && (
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
                                <img class="game-icon" src={gameIconUrl} alt="" loading="lazy" />
                              ) : (
                                <GameFallbackGlyph />
                              )}
                              <span>{t('live.playing', { game: member.gameName })}</span>
                            </span>
                          )}
                          {song && (
                            <span class="member-song song-row">
                              <span class="eq-bars" aria-hidden="true">
                                <span class="eq-bar" />
                                <span class="eq-bar" />
                                <span class="eq-bar" />
                              </span>
                              <span>
                                {t('live.listening', { title: song.title, artist: song.artist })}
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
  );
}
