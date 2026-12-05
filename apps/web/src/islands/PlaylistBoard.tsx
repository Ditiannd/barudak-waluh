import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  LiveStreamsResponseSchema,
  SONG_ARTIST_MAX_CHARS,
  SONG_TITLE_MAX_CHARS,
  SongsListResponseSchema,
  type AuthRole,
  type LiveStreamItem,
  type SongsListResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface PlaylistBoardProps {
  locale: Locale;
  userId: string;
  role: AuthRole;
  csrfToken: string;
}

/**
 * Community playlist & Live stream badge (TB-028 / BW-26, BW-27):
 * Displays Top 10 monthly songs with upvote toggle, 1/day Spotify/YouTube suggestions,
 * staff/author deletion, and opted-in Lagi live stream badges. Hidden when disabled.
 */
export default function PlaylistBoard({ locale, userId, role, csrfToken }: PlaylistBoardProps) {
  const t = createTranslator(locale);
  const [data, setData] = useState<SongsListResponse | null>(null);
  const [streams, setStreams] = useState<LiveStreamItem[]>([]);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    try {
      const [songsRes, streamsRes] = await Promise.all([
        fetch('/api/songs', { headers: { Accept: 'application/json' }, signal: signal ?? null }),
        fetch('/api/live/streams', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
      ]);
      if (songsRes.ok) {
        const parsed = SongsListResponseSchema.safeParse(await songsRes.json());
        if (parsed.success) {
          setData(parsed.data);
        }
      }
      if (streamsRes.ok) {
        const parsed = LiveStreamsResponseSchema.safeParse(await streamsRes.json());
        if (parsed.success) {
          setStreams(parsed.data.streams);
        }
      }
    } catch {
      // Ignore abort / disabled module.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const res = await fetch('/api/songs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ title: title.trim(), artist: artist.trim(), url: url.trim() }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      setTitle('');
      setArtist('');
      setUrl('');
      await loadData();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleVote = async (id: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/songs/${id}/vote`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      await loadData();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/songs/${id}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      await loadData();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!data && streams.length === 0) {
    return null;
  }

  const isStaff = role === 'staff' || role === 'owner';

  return (
    <section id="playlist" class="dash-card">
      {streams.length > 0 ? (
        <div class="dash-stack">
          <h2 class="dash-card-title">{t('liveStreams.heading')}</h2>
          <ul class="dash-list">
            {streams.map((stream) => (
              <li key={stream.userId} class="dash-list-row">
                <div class="dash-stack">
                  <span class="dash-badge">{t('liveStreams.badge')}</span>
                  <span class="dash-text">{stream.displayName}</span>
                  {stream.details ? <span class="dash-muted">{stream.details}</span> : null}
                </div>
                <a
                  href={stream.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="dash-btn dash-btn--secondary"
                >
                  {t('liveStreams.watchBtn')}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {data ? (
        <>
          <div class="dash-card-header">
            <h2 class="dash-card-title">{t('playlist.heading')}</h2>
            <span class="dash-badge">{data.month}</span>
          </div>
          <p class="dash-muted">{t('playlist.intro')}</p>

          {data.playlistEmbedUrl ? (
            <iframe
              class="dash-playlist-embed"
              src={data.playlistEmbedUrl}
              title={t('playlist.embedTitle')}
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              allow="encrypted-media; picture-in-picture"
            />
          ) : null}

          {data.playlistUrl ? (
            <p>
              <a
                href={data.playlistUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="dash-link"
              >
                {t('playlist.openOfficial')}
              </a>
            </p>
          ) : null}

          <form
            class="dash-form"
            onSubmit={(e) => {
              void handleSubmit(e);
            }}
          >
            <div class="dash-field">
              <label class="dash-label" htmlFor="playlist-title">
                {t('playlist.form.titleLabel')}
              </label>
              <input
                id="playlist-title"
                type="text"
                class="dash-input"
                maxLength={SONG_TITLE_MAX_CHARS}
                value={title}
                onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)}
                required
              />
            </div>

            <div class="dash-field">
              <label class="dash-label" htmlFor="playlist-artist">
                {t('playlist.form.artistLabel')}
              </label>
              <input
                id="playlist-artist"
                type="text"
                class="dash-input"
                maxLength={SONG_ARTIST_MAX_CHARS}
                value={artist}
                onInput={(e) => setArtist((e.currentTarget as HTMLInputElement).value)}
                required
              />
            </div>

            <div class="dash-field">
              <label class="dash-label" htmlFor="playlist-url">
                {t('playlist.form.urlLabel')}
              </label>
              <input
                id="playlist-url"
                type="url"
                class="dash-input"
                value={url}
                onInput={(e) => setUrl((e.currentTarget as HTMLInputElement).value)}
                required
              />
            </div>

            <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
              {t('playlist.form.submitBtn')}
            </button>
          </form>

          {error ? (
            <p class="dash-error-text" role="alert">
              {t('playlist.error')}
            </p>
          ) : null}

          {data.songs.length === 0 ? (
            <p class="dash-muted">{t('playlist.empty')}</p>
          ) : (
            <ul class="dash-list">
              {data.songs.map((song) => (
                <li key={song.id} class="dash-list-row">
                  <div class="dash-stack">
                    <a href={song.url} target="_blank" rel="noopener noreferrer" class="dash-link">
                      {song.title} — {song.artist}
                    </a>
                  </div>
                  <div class="dash-data-actions">
                    <button
                      type="button"
                      class={
                        song.votedByMe
                          ? 'dash-btn dash-btn--primary'
                          : 'dash-btn dash-btn--secondary'
                      }
                      disabled={busy}
                      onClick={() => {
                        void handleVote(song.id);
                      }}
                    >
                      {t('playlist.voteBtn', { count: String(song.voteCount) })}
                    </button>
                    {song.authorId === userId || isStaff ? (
                      <button
                        type="button"
                        class="dash-btn dash-btn--ghost"
                        disabled={busy}
                        onClick={() => {
                          void handleDelete(song.id);
                        }}
                      >
                        {t('playlist.deleteBtn')}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}
