import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  GIVEAWAY_MAX_WINNERS,
  GIVEAWAY_MIN_WINNERS,
  GIVEAWAY_TITLE_MAX_CHARS,
  GiveawayMutationResponseSchema,
  GiveawaysListResponseSchema,
  type AuthRole,
  type GiveawayItem,
  type GiveawayKind,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface GiveawaysBoardProps {
  locale: Locale;
  role: AuthRole;
  csrfToken: string;
}

/**
 * Giveaways & Polls board (TB-021 / BW-24):
 * Members enter giveaways or vote in polls; Staff creates or ends items early;
 * Owner rerolls ended giveaways. Stays hidden when `/api/giveaways` returns 404.
 */
export default function GiveawaysBoard({ locale, role, csrfToken }: GiveawaysBoardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [items, setItems] = useState<GiveawayItem[]>([]);
  const [kind, setKind] = useState<GiveawayKind>('giveaway');
  const [title, setTitle] = useState('');
  const [winners, setWinners] = useState(1);
  const [durationHours, setDurationHours] = useState(24);
  const [optionsText, setOptionsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadGiveaways = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/giveaways', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = GiveawaysListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setEnabled(true);
        setItems(parsed.data.items);
      }
    } catch {
      // Ignore abort / unavailable state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadGiveaways(controller.signal);
    return () => controller.abort();
  }, [loadGiveaways]);

  const handleCreate = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        kind,
        title: title.trim(),
        durationSeconds: Math.max(300, Math.round(durationHours * 3600)),
      };
      if (kind === 'giveaway') {
        body.winners = winners;
      } else {
        body.options = optionsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      const res = await fetch('/api/staff/giveaways', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = GiveawayMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setTitle('');
        setOptionsText('');
        void loadGiveaways();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleEnter = async (id: number, choice?: string) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/giveaways/${id}/enter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(choice ? { choice } : {}),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = GiveawayMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setItems((prev) => prev.map((it) => (it.id === id ? parsed.data.item : it)));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleAdminPost = async (url: string, id: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = GiveawayMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setItems((prev) => prev.map((it) => (it.id === id ? parsed.data.item : it)));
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
    <section id="giveaways" class="dash-card" aria-label={t('giveaways.heading')}>
      <h2 class="dash-card-title">{t('giveaways.heading')}</h2>
      {error ? (
        <p class="dash-error-text" role="alert">
          {t('giveaways.error')}
        </p>
      ) : null}

      {isStaff ? (
        <form class="dash-staff-block" onSubmit={(ev) => void handleCreate(ev)}>
          <label class="dash-field-label" htmlFor="gw-kind">
            {t('giveaways.form.kindLabel')}
          </label>
          <select
            id="gw-kind"
            class="dash-input"
            value={kind}
            onChange={(ev) =>
              setKind((ev.currentTarget as HTMLSelectElement).value as GiveawayKind)
            }
          >
            <option value="giveaway">{t('giveaways.kind.giveaway')}</option>
            <option value="poll">{t('giveaways.kind.poll')}</option>
          </select>
          <label class="dash-field-label" htmlFor="gw-title">
            {t('giveaways.form.titleLabel')}
          </label>
          <input
            id="gw-title"
            type="text"
            class="dash-input"
            minLength={3}
            maxLength={GIVEAWAY_TITLE_MAX_CHARS}
            value={title}
            onInput={(ev) => setTitle((ev.currentTarget as HTMLInputElement).value)}
            required
          />
          {kind === 'giveaway' ? (
            <>
              <label class="dash-field-label" htmlFor="gw-winners">
                {t('giveaways.form.winnersLabel')}
              </label>
              <input
                id="gw-winners"
                type="number"
                class="dash-input"
                min={GIVEAWAY_MIN_WINNERS}
                max={GIVEAWAY_MAX_WINNERS}
                value={winners}
                onInput={(ev) => setWinners(Number((ev.currentTarget as HTMLInputElement).value))}
              />
            </>
          ) : (
            <>
              <label class="dash-field-label" htmlFor="gw-options">
                {t('giveaways.form.optionsLabel')}
              </label>
              <input
                id="gw-options"
                type="text"
                class="dash-input"
                value={optionsText}
                onInput={(ev) => setOptionsText((ev.currentTarget as HTMLInputElement).value)}
                required
              />
            </>
          )}
          <label class="dash-field-label" htmlFor="gw-duration">
            {t('giveaways.form.durationLabel')}
          </label>
          <input
            id="gw-duration"
            type="number"
            class="dash-input"
            min={1}
            max={336}
            value={durationHours}
            onInput={(ev) => setDurationHours(Number((ev.currentTarget as HTMLInputElement).value))}
          />
          <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
            {t('giveaways.form.submitBtn')}
          </button>
        </form>
      ) : null}

      {items.length === 0 ? (
        <p class="dash-muted">{t('giveaways.empty')}</p>
      ) : (
        <ul class="dash-event-list">
          {items.map((item) => (
            <li key={item.id} class="dash-report-row">
              <div class="dash-report-head">
                <span class="dash-event-name">{item.title}</span>
                <span class="dash-status-tag">
                  {item.status === 'open'
                    ? t('giveaways.status.open')
                    : t('giveaways.status.closed')}
                </span>
              </div>
              <p class="dash-muted">
                {t('giveaways.entrantsCount', { count: String(item.entrantCount) })}
              </p>

              {item.kind === 'giveaway' && item.status === 'open' ? (
                <button
                  type="button"
                  class={
                    item.enteredByMe ? 'dash-btn dash-btn--ghost' : 'dash-btn dash-btn--primary'
                  }
                  disabled={busy || item.enteredByMe}
                  onClick={() => void handleEnter(item.id)}
                >
                  {item.enteredByMe ? t('giveaways.enteredBtn') : t('giveaways.enterBtn')}
                </button>
              ) : null}

              {item.kind === 'poll' && item.options ? (
                <div class="dash-data-actions">
                  {item.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      class={
                        item.myChoice === opt
                          ? 'dash-btn dash-btn--primary'
                          : 'dash-btn dash-btn--secondary'
                      }
                      disabled={busy || item.status !== 'open'}
                      onClick={() => void handleEnter(item.id, opt)}
                    >
                      {`${opt} (${item.optionCounts?.[opt] ?? 0})`}
                    </button>
                  ))}
                </div>
              ) : null}

              {item.drawResult && item.kind === 'giveaway' ? (
                <p class="dash-report-note">
                  {item.drawResult.winners.length > 0
                    ? t('giveaways.winnersLine', { winners: item.drawResult.winners.join(', ') })
                    : t('giveaways.noWinners')}
                </p>
              ) : null}

              <div class="dash-data-actions">
                {isStaff && item.status === 'open' ? (
                  <button
                    type="button"
                    class="dash-btn dash-btn--danger"
                    disabled={busy}
                    onClick={() =>
                      void handleAdminPost(`/api/staff/giveaways/${item.id}/end`, item.id)
                    }
                  >
                    {t('giveaways.endBtn')}
                  </button>
                ) : null}
                {role === 'owner' && item.kind === 'giveaway' && item.status === 'closed' ? (
                  <button
                    type="button"
                    class="dash-btn dash-btn--secondary"
                    disabled={busy}
                    onClick={() =>
                      void handleAdminPost(`/api/owner/giveaways/${item.id}/reroll`, item.id)
                    }
                  >
                    {t('giveaways.rerollBtn')}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
