import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  transformWidgetSnapshot,
  type LiveWidgetSnapshot,
  type WidgetMemberView,
} from '@barudak-waluh/shared';

export interface StatusPanelProps {
  guildId: string;
  inviteUrl: string;
  hiddenMembers: readonly string[];
  locale?: 'id' | 'en';
}

const POLL_INTERVAL_MS = 60_000;
const MAX_MINI_AVATARS = 4;

const COPY = {
  id: {
    heading: 'Lagi ngapain di server?',
    sub: 'Update langsung dari Discord.',
    onlineLine: (n: number) => `${n} orang online sekarang`,
    voiceTitle: 'Voice',
    membersTitle: 'Sedang online',
    emptyVoice: 'Belum ada channel voice yang terbuka.',
    emptyMembers: 'Belum ada penghuni yang online sekarang.',
    emptyRoom: 'Kosong',
    inRoom: (n: number) => `${n} orang di dalam`,
    playing: (game: string) => `Main ${game}`,
    unavailable: 'Data sementara tidak tersedia. Coba lagi sebentar lagi.',
    stale: (mins: number) => `Terakhir diperbarui ${mins} menit lalu`,
    retry: 'Coba lagi',
    join: 'Join Discord',
    loadingLabel: 'Memuat status server Discord',
    statusLabel: {
      online: 'Online',
      idle: 'Diam',
      dnd: 'Sibuk',
      offline: 'Offline',
    },
  },
  en: {
    heading: 'What is going on in the server?',
    sub: 'Live from Discord.',
    onlineLine: (n: number) => `${n} people online now`,
    voiceTitle: 'Voice',
    membersTitle: 'Online now',
    emptyVoice: 'No open voice channels right now.',
    emptyMembers: 'No members online right now.',
    emptyRoom: 'Empty',
    inRoom: (n: number) => `${n} inside`,
    playing: (game: string) => `Playing ${game}`,
    unavailable: 'Data is temporarily unavailable. Please try again shortly.',
    stale: (mins: number) => `Last updated ${mins} minutes ago`,
    retry: 'Try again',
    join: 'Join Discord',
    loadingLabel: 'Loading Discord server status',
    statusLabel: {
      online: 'Online',
      idle: 'Idle',
      dnd: 'Busy',
      offline: 'Offline',
    },
  },
} as const;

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

export default function StatusPanel({
  guildId,
  inviteUrl,
  hiddenMembers,
  locale = 'id',
}: StatusPanelProps) {
  const t = COPY[locale];
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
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

  return (
    <div class="status-panel">
      <div class="status-header">
        <div>
          <h2>{t.heading}</h2>
          <p>{t.sub}</p>
        </div>
        <a class="btn btn-primary" href={inviteUrl} target="_blank" rel="noopener noreferrer">
          {t.join}
        </a>
      </div>

      {state.kind === 'loading' && (
        <div class="card" role="status" aria-label={t.loadingLabel}>
          <div class="skeleton-stack">
            <div class="skeleton-line" />
            <div class="skeleton-line" />
            <div class="skeleton-line" />
          </div>
        </div>
      )}

      {state.kind === 'unavailable' && (
        <div class="card status-error-card" role="status">
          <p>{t.unavailable}</p>
          <button type="button" class="btn btn-secondary" onClick={() => void loadWidget()}>
            {t.retry}
          </button>
        </div>
      )}

      {state.kind === 'ready' && (
        <>
          <div class="status-count" aria-live="polite">
            <span class="status-live-dot" aria-hidden="true" />
            <span>{t.onlineLine(state.snapshot.onlineHumans)}</span>
          </div>

          {state.stale && (
            <div class="status-stale-banner" role="status">
              <span>{t.stale(getMinutesSince(state.snapshot.fetchedAt))}</span>
              <button type="button" class="btn btn-secondary" onClick={() => void loadWidget()}>
                {t.retry}
              </button>
            </div>
          )}

          <div class="status-grid">
            <article class="card">
              <h3>{t.voiceTitle}</h3>
              {state.snapshot.voiceChannels.length === 0 ? (
                <p class="status-empty">{t.emptyVoice}</p>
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
                              ? t.emptyRoom
                              : t.inRoom(channel.members.length)}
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
              <h3>{t.membersTitle}</h3>
              {state.snapshot.members.length === 0 ? (
                <p class="status-empty">{t.emptyMembers}</p>
              ) : (
                <ul class="status-list">
                  {state.snapshot.members.map((member) => (
                    <li class="member-row" key={member.id}>
                      <MemberAvatar member={member} />
                      <div class="member-info">
                        <span class="member-name">{member.name}</span>
                        {member.gameName && (
                          <span class="member-game">{t.playing(member.gameName)}</span>
                        )}
                      </div>
                      <span class="member-status-badge">
                        <span class={`status-dot status-dot-${member.status}`} aria-hidden="true" />
                        <span>{t.statusLabel[member.status]}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>
        </>
      )}
    </div>
  );
}
