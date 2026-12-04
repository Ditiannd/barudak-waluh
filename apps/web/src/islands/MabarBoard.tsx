import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  LFG_GAME_MAX_CHARS,
  LFG_MAX_SLOTS,
  LFG_MIN_SLOTS,
  LFG_NOTE_MAX_CHARS,
  LfgListResponseSchema,
  LfgMutationResponseSchema,
  type AuthRole,
  type LfgPostItem,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface MabarBoardProps {
  locale: Locale;
  userId: string;
  role: AuthRole;
  csrfToken: string;
}

/**
 * Mabar finder / LFG board (TB-018 / BW-20):
 * Lists open LFG posts, lets signed-in members create a post (2-10 slots, up to 24 h ahead),
 * join/leave, or cancel their own post (and staff can remove any post).
 * Stays hidden when `/api/lfg` returns 404 (`modules.community: false`).
 */
export default function MabarBoard({ locale, userId, role, csrfToken }: MabarBoardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [posts, setPosts] = useState<LfgPostItem[]>([]);
  const [game, setGame] = useState('');
  const [note, setNote] = useState('');
  const [slots, setSlots] = useState(4);
  const [startsInMinutes, setStartsInMinutes] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadPosts = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/lfg', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = LfgListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setEnabled(true);
        setPosts(parsed.data.posts);
      }
    } catch {
      // Ignore abort / unavailable state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadPosts(controller.signal);
    return () => controller.abort();
  }, [loadPosts]);

  const handleCreate = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const startsAt = Math.floor(Date.now() / 1000) + Math.max(0, startsInMinutes) * 60;
      const res = await fetch('/api/lfg', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          game: game.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
          startsAt,
          slots,
        }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = LfgMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setGame('');
        setNote('');
        void loadPosts();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleJoinToggle = async (post: LfgPostItem) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/lfg/${post.id}/join`, {
        method: post.joinedByMe ? 'DELETE' : 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      void loadPosts();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async (postId: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/lfg/${postId}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      setPosts((prev) => prev.filter((p) => p.id !== postId));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return null;
  }

  const isStaff = role === 'staff' || role === 'owner';

  return (
    <section id="mabar" class="dash-card" aria-label={t('mabar.heading')}>
      <h2 class="dash-card-title">{t('mabar.heading')}</h2>
      {error ? (
        <p class="dash-error-text" role="alert">
          {t('mabar.error')}
        </p>
      ) : null}

      <form class="dash-staff-block" onSubmit={(ev) => void handleCreate(ev)}>
        <label class="dash-field-label" htmlFor="mabar-game">
          {t('mabar.form.gameLabel')}
        </label>
        <input
          id="mabar-game"
          type="text"
          class="dash-input"
          maxLength={LFG_GAME_MAX_CHARS}
          value={game}
          onInput={(ev) => setGame((ev.currentTarget as HTMLInputElement).value)}
          required
        />
        <label class="dash-field-label" htmlFor="mabar-note">
          {t('mabar.form.noteLabel')}
        </label>
        <input
          id="mabar-note"
          type="text"
          class="dash-input"
          maxLength={LFG_NOTE_MAX_CHARS}
          value={note}
          onInput={(ev) => setNote((ev.currentTarget as HTMLInputElement).value)}
        />
        <div class="dash-data-actions">
          <label class="dash-field-label" htmlFor="mabar-slots">
            {t('mabar.form.slotsLabel')}
          </label>
          <input
            id="mabar-slots"
            type="number"
            class="dash-input"
            min={LFG_MIN_SLOTS}
            max={LFG_MAX_SLOTS}
            value={slots}
            onInput={(ev) => setSlots(Number((ev.currentTarget as HTMLInputElement).value))}
          />
          <label class="dash-field-label" htmlFor="mabar-start">
            {t('mabar.form.startLabel')}
          </label>
          <input
            id="mabar-start"
            type="number"
            class="dash-input"
            min={0}
            max={1440}
            value={startsInMinutes}
            onInput={(ev) =>
              setStartsInMinutes(Number((ev.currentTarget as HTMLInputElement).value))
            }
          />
        </div>
        <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
          {t('mabar.form.submitBtn')}
        </button>
      </form>

      {posts.length === 0 ? (
        <p class="dash-muted">{t('mabar.empty')}</p>
      ) : (
        <ul class="dash-event-list">
          {posts.map((post) => {
            const isAuthor = post.authorId === userId;
            return (
              <li key={post.id} class="dash-report-row">
                <div class="dash-report-head">
                  <span class="dash-event-name">{post.game}</span>
                  <span class="dash-status-tag">
                    {t('mabar.slotsBadge', {
                      joined: String(post.joinedCount),
                      slots: String(post.slots),
                    })}
                  </span>
                </div>
                {post.note ? <p class="dash-report-note">{post.note}</p> : null}
                <div class="dash-data-actions">
                  {!isAuthor ? (
                    <button
                      type="button"
                      class={
                        post.joinedByMe
                          ? 'dash-btn dash-btn--ghost'
                          : 'dash-btn dash-btn--secondary'
                      }
                      disabled={busy}
                      onClick={() => void handleJoinToggle(post)}
                    >
                      {post.joinedByMe ? t('mabar.leaveBtn') : t('mabar.joinBtn')}
                    </button>
                  ) : null}
                  {isAuthor || isStaff ? (
                    <button
                      type="button"
                      class="dash-btn dash-btn--danger"
                      disabled={busy}
                      onClick={() => void handleClose(post.id)}
                    >
                      {t('mabar.closeBtn')}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
