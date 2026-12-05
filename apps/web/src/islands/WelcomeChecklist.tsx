import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  WelcomeStateResponseSchema,
  type WelcomeSelfReportableStep,
  type WelcomeStateResponse,
  type WelcomeStep,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface WelcomeChecklistProps {
  locale: Locale;
  csrfToken: string;
}

const STEP_LABEL_KEYS: Record<WelcomeStep, MessageKey> = {
  read_rules: 'welcome.step.read_rules',
  pick_role: 'welcome.step.pick_role',
  say_hi: 'welcome.step.say_hi',
  join_voice: 'welcome.step.join_voice',
};

/**
 * Newcomer welcome checklist (TB-024 / BW-32):
 * Displays 4 onboarding steps (`read_rules`, auto `pick_role`, self-reported `say_hi` & `join_voice`),
 * lets members toggle self-reportable steps with CSRF, and stays hidden if the API is unavailable.
 */
export default function WelcomeChecklist({ locale, csrfToken }: WelcomeChecklistProps) {
  const t = createTranslator(locale);
  const [state, setState] = useState<WelcomeStateResponse | null>(null);
  const [savingStep, setSavingStep] = useState<WelcomeStep | null>(null);
  const [error, setError] = useState(false);

  const loadWelcome = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/welcome', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = WelcomeStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
      }
    } catch {
      // Ignore abort / unavailable state.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadWelcome(controller.signal);
    return () => controller.abort();
  }, [loadWelcome]);

  const handleToggleStep = async (step: WelcomeSelfReportableStep, nextDone: boolean) => {
    setError(false);
    setSavingStep(step);
    try {
      const res = await fetch('/api/welcome', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ step, done: nextDone }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const parsed = WelcomeStateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setState(parsed.data);
      }
    } catch {
      setError(true);
    } finally {
      setSavingStep(null);
    }
  };

  if (!state) {
    return null;
  }

  const progressSteps = Math.min(
    4,
    Math.max(0, Math.round((state.completedCount / Math.max(1, state.totalCount)) * 4)),
  );

  return (
    <section id="welcome-checklist" class="dash-card" aria-label={t('welcome.heading')}>
      <div class="dash-card-header">
        <h2 class="dash-card-title">{t('welcome.heading')}</h2>
        <span class="dash-status-tag">
          {t('welcome.progress', {
            done: String(state.completedCount),
            total: String(state.totalCount),
          })}
        </span>
      </div>
      <div
        class="dash-progress-track"
        role="progressbar"
        aria-valuenow={state.completedCount}
        aria-valuemin={0}
        aria-valuemax={state.totalCount}
        aria-label={t('welcome.heading')}
      >
        <div class={`dash-progress-fill dash-progress-w${progressSteps}`} />
      </div>
      {error ? (
        <p class="dash-error-text" role="alert">
          {t('welcome.error')}
        </p>
      ) : null}
      <ul class="dash-event-list">
        {state.steps.map((item) => (
          <li key={item.step} class="dash-event-row">
            <div class="dash-event-info">
              <span class="dash-event-name">{t(STEP_LABEL_KEYS[item.step])}</span>
              <span class={item.done ? 'dash-status-tag' : 'dash-muted'}>
                {item.done
                  ? t('welcome.status.done')
                  : item.mode === 'auto'
                    ? t('welcome.status.auto')
                    : t('welcome.status.pending')}
              </span>
            </div>
            {item.mode === 'self' ? (
              <button
                type="button"
                class={item.done ? 'dash-btn dash-btn--ghost' : 'dash-btn dash-btn--secondary'}
                disabled={savingStep === item.step}
                onClick={() =>
                  void handleToggleStep(item.step as WelcomeSelfReportableStep, !item.done)
                }
              >
                {item.done ? t('welcome.action.undo') : t('welcome.action.markDone')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {state.customerRoleGranted ? (
        <p class="dash-muted">{t('welcome.customerRoleActive')}</p>
      ) : null}
    </section>
  );
}
