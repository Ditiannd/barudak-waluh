import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  IDEA_BODY_MAX_CHARS,
  IDEA_STATUSES,
  IDEA_TITLE_MAX_CHARS,
  IdeaMutationResponseSchema,
  IdeasListResponseSchema,
  type AuthRole,
  type IdeaItem,
  type IdeaStatus,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface IdeasBoardProps {
  locale: Locale;
  role: AuthRole;
  csrfToken: string;
}

const STATUS_KEYS: Record<IdeaStatus, MessageKey> = {
  new: 'ideas.status.new',
  planned: 'ideas.status.planned',
  doing: 'ideas.status.doing',
  done: 'ideas.status.done',
  declined: 'ideas.status.declined',
};

/**
 * Suggestion board with voting (TB-019 / BW-22):
 * Lets members submit ideas (title <= 80, body <= 500), toggle upvotes (one per member),
 * and lets staff/owner update status. Hidden when `/api/ideas` returns 404 (`modules.community: false`).
 */
export default function IdeasBoard({ locale, role, csrfToken }: IdeasBoardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [ideas, setIdeas] = useState<IdeaItem[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadIdeas = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/ideas', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = IdeasListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setEnabled(true);
        setIdeas(parsed.data.ideas);
      }
    } catch {
      // Ignore abort / unavailable state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadIdeas(controller.signal);
    return () => controller.abort();
  }, [loadIdeas]);

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const res = await fetch('/api/ideas', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ title: title.trim(), body: body.trim() }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = IdeaMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setTitle('');
        setBody('');
        void loadIdeas();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleVote = async (ideaId: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/ideas/${ideaId}/vote`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = IdeaMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setIdeas((prev) => prev.map((it) => (it.id === ideaId ? parsed.data.idea : it)));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleStaffStatus = async (ideaId: number, status: IdeaStatus) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/staff/ideas/${ideaId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = IdeaMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setIdeas((prev) => prev.map((it) => (it.id === ideaId ? parsed.data.idea : it)));
      }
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
    <section id="ideas" class="dash-card" aria-label={t('ideas.heading')}>
      <h2 class="dash-card-title">{t('ideas.heading')}</h2>
      {error ? (
        <p class="dash-error-text" role="alert">
          {t('ideas.error')}
        </p>
      ) : null}

      <form class="dash-staff-block" onSubmit={(ev) => void handleSubmit(ev)}>
        <label class="dash-field-label" htmlFor="idea-title">
          {t('ideas.form.titleLabel')}
        </label>
        <input
          id="idea-title"
          type="text"
          class="dash-input"
          minLength={3}
          maxLength={IDEA_TITLE_MAX_CHARS}
          value={title}
          onInput={(ev) => setTitle((ev.currentTarget as HTMLInputElement).value)}
          required
        />
        <label class="dash-field-label" htmlFor="idea-body">
          {t('ideas.form.bodyLabel')}
        </label>
        <textarea
          id="idea-body"
          class="dash-input"
          minLength={10}
          maxLength={IDEA_BODY_MAX_CHARS}
          value={body}
          onInput={(ev) => setBody((ev.currentTarget as HTMLTextAreaElement).value)}
          required
        />
        <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
          {t('ideas.form.submitBtn')}
        </button>
      </form>

      {ideas.length === 0 ? (
        <p class="dash-muted">{t('ideas.empty')}</p>
      ) : (
        <ul class="dash-event-list">
          {ideas.map((idea) => (
            <li key={idea.id} class="dash-report-row">
              <div class="dash-report-head">
                <span class="dash-event-name">{idea.title}</span>
                <span class="dash-status-tag">{t(STATUS_KEYS[idea.status])}</span>
              </div>
              <p class="dash-report-note">{idea.body}</p>
              <div class="dash-data-actions">
                <button
                  type="button"
                  class={
                    idea.votedByMe ? 'dash-btn dash-btn--primary' : 'dash-btn dash-btn--secondary'
                  }
                  aria-pressed={idea.votedByMe ? 'true' : 'false'}
                  disabled={busy}
                  onClick={() => void handleVote(idea.id)}
                >
                  {t('ideas.voteBtn', { count: String(idea.voteCount) })}
                </button>
                {isStaff ? (
                  <select
                    aria-label={t('ideas.staffStatusLabel')}
                    class="dash-input"
                    value={idea.status}
                    disabled={busy}
                    onChange={(ev) =>
                      void handleStaffStatus(
                        idea.id,
                        (ev.currentTarget as HTMLSelectElement).value as IdeaStatus,
                      )
                    }
                  >
                    {IDEA_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {t(STATUS_KEYS[st])}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
