import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  MOTW_REASON_MAX_CHARS,
  MotwStateResponseSchema,
  type AuthRole,
  type MotwStateResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface MotwCardProps {
  locale: Locale;
  userId: string;
  role: AuthRole;
  csrfToken: string;
}

/**
 * Member of the week card (TB-020 / BW-21):
 * Monday–Saturday nomination & hidden-tally voting, Sunday winner reveal,
 * and Owner early-announce / undo controls. Hidden when `/api/motw` returns 404.
 */
export default function MotwCard({ locale, userId, role, csrfToken }: MotwCardProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<MotwStateResponse | null>(null);
  const [nomineeId, setNomineeId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadMotw = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/motw', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = MotwStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
      }
    } catch {
      // Ignore abort / unavailable state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadMotw(controller.signal);
    return () => controller.abort();
  }, [loadMotw]);

  const handleNominate = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const res = await fetch('/api/motw/nominate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ nomineeId: nomineeId.trim(), reason: reason.trim() }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = MotwStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
        setNomineeId('');
        setReason('');
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleVote = async (targetId: string) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch('/api/motw/vote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ nomineeId: targetId }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = MotwStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerAction = async (method: 'POST' | 'DELETE') => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch('/api/owner/motw/announce', {
        method,
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = MotwStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!state) {
    return null;
  }

  return (
    <section id="motw" class="dash-card" aria-label={t('motw.heading')}>
      <div class="dash-report-head">
        <h2 class="dash-card-title">{t('motw.heading')}</h2>
        <span class="dash-status-tag">
          {state.announced
            ? t('motw.status.announced')
            : state.votingOpen
              ? t('motw.status.open')
              : t('motw.status.closed')}
        </span>
      </div>

      {error ? (
        <p class="dash-error-text" role="alert">
          {t('motw.error')}
        </p>
      ) : null}

      {state.winner ? (
        <p class="dash-report-note">
          {t('motw.winnerBanner', { userId: state.winner.userId, week: state.winner.week })}
        </p>
      ) : (
        <p class="dash-muted">{t('motw.hiddenTallyNote')}</p>
      )}

      {state.votingOpen ? (
        <form class="dash-staff-block" onSubmit={(ev) => void handleNominate(ev)}>
          <label class="dash-field-label" htmlFor="motw-nominee">
            {t('motw.form.nomineeLabel')}
          </label>
          <input
            id="motw-nominee"
            type="text"
            class="dash-input"
            value={nomineeId}
            onInput={(ev) => setNomineeId((ev.currentTarget as HTMLInputElement).value)}
            required
          />
          <label class="dash-field-label" htmlFor="motw-reason">
            {t('motw.form.reasonLabel')}
          </label>
          <input
            id="motw-reason"
            type="text"
            class="dash-input"
            minLength={5}
            maxLength={MOTW_REASON_MAX_CHARS}
            value={reason}
            onInput={(ev) => setReason((ev.currentTarget as HTMLInputElement).value)}
            required
          />
          <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
            {t('motw.form.submitBtn')}
          </button>
        </form>
      ) : null}

      {state.nominees.length === 0 ? (
        <p class="dash-muted">{t('motw.empty')}</p>
      ) : (
        <ul class="dash-event-list">
          {state.nominees.map((nom) => {
            const isSelf = nom.nomineeId === userId;
            const isMyVote = state.myVote === nom.nomineeId;
            return (
              <li key={nom.nomineeId} class="dash-report-row">
                <div class="dash-report-head">
                  <span class="dash-event-name">{nom.nomineeId}</span>
                  {nom.voteCount !== null ? (
                    <span class="dash-status-tag">
                      {t('motw.votesBadge', { count: String(nom.voteCount) })}
                    </span>
                  ) : null}
                </div>
                <p class="dash-report-note">{nom.reason}</p>
                {state.votingOpen && !isSelf ? (
                  <button
                    type="button"
                    class={isMyVote ? 'dash-btn dash-btn--primary' : 'dash-btn dash-btn--secondary'}
                    aria-pressed={isMyVote ? 'true' : 'false'}
                    disabled={busy}
                    onClick={() => void handleVote(nom.nomineeId)}
                  >
                    {isMyVote ? t('motw.votedBtn') : t('motw.voteBtn')}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {role === 'owner' ? (
        <div class="dash-data-actions">
          {!state.announced && state.nominees.length > 0 ? (
            <button
              type="button"
              class="dash-btn dash-btn--secondary"
              disabled={busy}
              onClick={() => void handleOwnerAction('POST')}
            >
              {t('motw.owner.announceBtn')}
            </button>
          ) : null}
          {state.announced ? (
            <button
              type="button"
              class="dash-btn dash-btn--danger"
              disabled={busy}
              onClick={() => void handleOwnerAction('DELETE')}
            >
              {t('motw.owner.undoBtn')}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
