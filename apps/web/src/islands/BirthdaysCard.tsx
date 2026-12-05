import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  MAX_DAYS_PER_MONTH,
  MyBirthdayResponseSchema,
  TodayBirthdaysResponseSchema,
  type MemberBirthday,
  type TodayBirthdaysResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface BirthdaysCardProps {
  locale: Locale;
  csrfToken: string;
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/**
 * Opt-in Birthdays card (TB-025 / BW-25):
 * Stores day and month only (never a birth year), defaults public visibility to off,
 * and shows today's public birthdays strip. Hidden when `/api/birthday` returns 404.
 */
export default function BirthdaysCard({ locale, csrfToken }: BirthdaysCardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [saved, setSaved] = useState<MemberBirthday | null>(null);
  const [today, setToday] = useState<TodayBirthdaysResponse | null>(null);
  const [month, setMonth] = useState(1);
  const [day, setDay] = useState(1);
  const [isPublic, setIsPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    try {
      const [mineRes, todayRes] = await Promise.all([
        fetch('/api/birthday', { headers: { Accept: 'application/json' }, signal: signal ?? null }),
        fetch('/api/birthdays/today', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
      ]);
      if (!mineRes.ok) {
        return;
      }
      const mineParsed = MyBirthdayResponseSchema.safeParse(await mineRes.json());
      if (mineParsed.success) {
        setEnabled(true);
        setSaved(mineParsed.data.birthday);
        if (mineParsed.data.birthday) {
          setMonth(mineParsed.data.birthday.month);
          setDay(mineParsed.data.birthday.day);
          setIsPublic(mineParsed.data.birthday.public);
        }
      }
      if (todayRes.ok) {
        const todayParsed = TodayBirthdaysResponseSchema.safeParse(await todayRes.json());
        if (todayParsed.success) {
          setToday(todayParsed.data);
        }
      }
    } catch {
      // Ignore abort / disabled module state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const maxDayForMonth = MAX_DAYS_PER_MONTH[month - 1] ?? 31;

  const handleSave = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setSavedFlash(false);
    setBusy(true);
    try {
      const clampedDay = Math.min(Math.max(1, day), maxDayForMonth);
      const res = await fetch('/api/birthday', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ day: clampedDay, month, public: isPublic }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = MyBirthdayResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setSaved(parsed.data.birthday);
        setSavedFlash(true);
        await loadData();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setError(false);
    setSavedFlash(false);
    setBusy(true);
    try {
      const res = await fetch('/api/birthday', {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      setSaved(null);
      setIsPublic(false);
      await loadData();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return null;
  }

  return (
    <section id="ulang-tahun" class="dash-card">
      <div class="dash-card-header">
        <h2 class="dash-card-title">{t('birthdays.heading')}</h2>
        {saved ? (
          <span class="dash-badge">
            {String(saved.day).padStart(2, '0')}/{String(saved.month).padStart(2, '0')}
          </span>
        ) : null}
      </div>

      <p class="dash-muted">{t('birthdays.noYearNote')}</p>

      <div class="dash-stack">
        <p class="dash-label">{t('birthdays.todayHeading')}</p>
        {today && today.birthdays.length > 0 ? (
          <ul class="dash-list">
            {today.birthdays.map((item) => (
              <li key={item.userId} class="dash-list-row">
                <span>{t('birthdays.todayItem', { userId: item.userId })}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p class="dash-muted">{t('birthdays.todayEmpty')}</p>
        )}
      </div>

      <form
        class="dash-form"
        onSubmit={(e) => {
          void handleSave(e);
        }}
      >
        <div class="dash-field">
          <label class="dash-label" htmlFor="birthday-month">
            {t('birthdays.form.monthLabel')}
          </label>
          <select
            id="birthday-month"
            class="dash-input"
            value={month}
            onChange={(e) => {
              const nextMonth = Number((e.currentTarget as HTMLSelectElement).value);
              setMonth(nextMonth);
              const nextMax = MAX_DAYS_PER_MONTH[nextMonth - 1] ?? 31;
              if (day > nextMax) {
                setDay(nextMax);
              }
            }}
          >
            {MONTHS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div class="dash-field">
          <label class="dash-label" htmlFor="birthday-day">
            {t('birthdays.form.dayLabel')}
          </label>
          <input
            id="birthday-day"
            type="number"
            class="dash-input"
            min={1}
            max={maxDayForMonth}
            value={day}
            onInput={(e) => setDay(Number((e.currentTarget as HTMLInputElement).value))}
          />
        </div>

        <div class="dash-switch-row">
          <label class="dash-label" htmlFor="birthday-public-toggle">
            {t('birthdays.form.publicLabel')}
          </label>
          <button
            id="birthday-public-toggle"
            type="button"
            role="switch"
            aria-checked={isPublic}
            class={`dash-switch${isPublic ? ' is-on' : ''}`}
            onClick={() => setIsPublic((prev) => !prev)}
          >
            <span class="dash-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        <div class="dash-data-actions">
          <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
            {t('birthdays.form.saveBtn')}
          </button>
          {saved ? (
            <button
              type="button"
              class="dash-btn dash-btn--ghost"
              disabled={busy}
              onClick={() => {
                void handleRemove();
              }}
            >
              {t('birthdays.form.removeBtn')}
            </button>
          ) : null}
        </div>
      </form>

      {savedFlash ? (
        <p class="dash-saved-note" role="status">
          {t('birthdays.saved')}
        </p>
      ) : null}

      {error ? (
        <p class="dash-error-text" role="alert">
          {t('birthdays.error')}
        </p>
      ) : null}
    </section>
  );
}
