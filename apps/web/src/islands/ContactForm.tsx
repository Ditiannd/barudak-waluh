import { useEffect, useRef, useState } from 'preact/hooks';
import { ContactFormSchema, FormAcceptedResponseSchema } from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface ContactFormProps {
  locale: Locale;
  turnstileSiteKey?: string | undefined;
}

type TurnstileStatus = 'idle' | 'checking' | 'interactive' | 'ready' | 'error';

type SubmitState = { kind: 'idle' } | { kind: 'submitting' } | { kind: 'success'; queued: boolean };

const MAX_MESSAGE_CHARS = 1500;
const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function mapStatusToErrorKey(status: number): MessageKey {
  if (status === 400 || status === 413) {
    return 'contact.errorValidation';
  }
  if (status === 403) {
    return 'contact.errorVerification';
  }
  if (status === 429) {
    return 'contact.errorRateLimited';
  }
  return 'contact.errorUnavailable';
}

function getVerifyStatusKey(status: TurnstileStatus): MessageKey {
  if (status === 'ready') {
    return 'contact.verifyReady';
  }
  if (status === 'interactive') {
    return 'contact.verifyInteractive';
  }
  if (status === 'error') {
    return 'contact.verifyError';
  }
  return 'contact.verifyChecking';
}

function buildContactPayload(fields: {
  name: string;
  discordHandle: string;
  subject: string;
  message: string;
  turnstileToken: string;
}): Record<string, string> {
  const payload: Record<string, string> = {
    name: fields.name,
    subject: fields.subject,
    message: fields.message,
    turnstileToken: fields.turnstileToken,
  };
  const trimmedHandle = fields.discordHandle.trim();
  if (trimmedHandle.length > 0) {
    payload.discordHandle = trimmedHandle;
  }
  return payload;
}

/** Accessible bilingual contact form island wired to POST /api/forms/contact (F1). */
export default function ContactForm({ locale, turnstileSiteKey }: ContactFormProps) {
  const t = createTranslator(locale);
  const siteKey = turnstileSiteKey?.trim() ?? '';

  const [name, setName] = useState('');
  const [discordHandle, setDiscordHandle] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileStatus, setTurnstileStatus] = useState<TurnstileStatus>('idle');
  const [submitState, setSubmitState] = useState<SubmitState>({ kind: 'idle' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resetTick, setResetTick] = useState(0);

  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const isSuccess = submitState.kind === 'success';
  const isSubmitting = submitState.kind === 'submitting';

  // Render Cloudflare Turnstile explicitly with interaction-only appearance (FACTS.md #56).
  useEffect(() => {
    if (!siteKey || isSuccess) {
      return;
    }
    const container = turnstileBoxRef.current;
    if (!container) {
      return;
    }

    let cancelled = false;
    setTurnstileToken('');
    setTurnstileStatus('checking');

    function mountWidget() {
      if (cancelled || !window.turnstile || !turnstileBoxRef.current || widgetIdRef.current) {
        return;
      }
      widgetIdRef.current = window.turnstile.render(turnstileBoxRef.current, {
        sitekey: siteKey,
        theme: 'dark',
        size: 'flexible',
        appearance: 'interaction-only',
        language: locale,
        callback: (token: string) => {
          if (cancelled) return;
          setTurnstileToken(token);
          setTurnstileStatus('ready');
          setErrorMsg(null);
        },
        'before-interactive-callback': () => {
          if (cancelled) return;
          setTurnstileStatus('interactive');
        },
        'after-interactive-callback': () => {
          if (cancelled) return;
          setTurnstileStatus('checking');
        },
        'expired-callback': () => {
          if (cancelled) return;
          setTurnstileToken('');
          setTurnstileStatus('checking');
        },
        'error-callback': () => {
          if (cancelled) return;
          setTurnstileToken('');
          setTurnstileStatus('error');
        },
      });
    }

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
    );
    if (window.turnstile) {
      mountWidget();
    } else if (existing) {
      existing.addEventListener('load', mountWidget, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.addEventListener('load', mountWidget, { once: true });
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current) {
        window.turnstile?.remove?.(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, locale, isSuccess, resetTick]);

  function resetTurnstile() {
    window.turnstile?.reset(widgetIdRef.current ?? undefined);
    setTurnstileToken('');
    setTurnstileStatus('checking');
  }

  async function handleSubmit(ev: Event) {
    ev.preventDefault();
    if (!siteKey || isSubmitting) {
      return;
    }
    setErrorMsg(null);

    if (!turnstileToken) {
      setErrorMsg(t('contact.turnstileRequired'));
      return;
    }

    const candidate = buildContactPayload({
      name,
      discordHandle,
      subject,
      message,
      turnstileToken,
    });
    const parsed = ContactFormSchema.safeParse(candidate);
    if (!parsed.success) {
      setErrorMsg(t('contact.errorValidation'));
      return;
    }

    setSubmitState({ kind: 'submitting' });
    try {
      const response = await fetch('/api/forms/contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(parsed.data),
      });

      if (response.status === 202) {
        const raw: unknown = await response.json().catch(() => null);
        const accepted = FormAcceptedResponseSchema.safeParse(raw);
        setName('');
        setDiscordHandle('');
        setSubject('');
        setMessage('');
        setTurnstileToken('');
        setSubmitState({
          kind: 'success',
          queued: accepted.success ? accepted.data.queued : false,
        });
        return;
      }

      setErrorMsg(t(mapStatusToErrorKey(response.status)));
      setSubmitState({ kind: 'idle' });
      resetTurnstile();
    } catch {
      setErrorMsg(t('contact.errorUnavailable'));
      setSubmitState({ kind: 'idle' });
      resetTurnstile();
    }
  }

  function handleSendAnother() {
    setErrorMsg(null);
    setSubmitState({ kind: 'idle' });
    setResetTick((prev) => prev + 1);
  }

  if (!siteKey) {
    return (
      <div class="contact-status-box" role="status">
        <p>{t('contact.turnstileMissing')}</p>
      </div>
    );
  }

  if (submitState.kind === 'success') {
    return (
      <div class="contact-success-box" role="status" aria-live="polite">
        <p class="contact-success-title">{t('contact.successHeading')}</p>
        <p class="contact-success-body">
          {submitState.queued ? t('contact.successQueued') : t('contact.successBody')}
        </p>
        <button type="button" class="btn btn-secondary" onClick={handleSendAnother}>
          {t('contact.sendAnother')}
        </button>
      </div>
    );
  }

  return (
    <form class="contact-form" aria-busy={isSubmitting} onSubmit={(ev) => void handleSubmit(ev)}>
      <div class="contact-field-row">
        <div class="contact-field">
          <label class="contact-label" for="contact-name">
            {t('contact.nameLabel')}
          </label>
          <input
            id="contact-name"
            name="name"
            type="text"
            class="contact-input"
            autoComplete="name"
            required
            minLength={2}
            maxLength={60}
            disabled={isSubmitting}
            value={name}
            placeholder={t('contact.namePlaceholder')}
            onInput={(ev) => setName((ev.target as HTMLInputElement).value)}
          />
        </div>

        <div class="contact-field">
          <label class="contact-label" for="contact-discord">
            {t('contact.discordLabel')}
          </label>
          <input
            id="contact-discord"
            name="discordHandle"
            type="text"
            class="contact-input"
            autoComplete="off"
            maxLength={40}
            disabled={isSubmitting}
            value={discordHandle}
            placeholder={t('contact.discordPlaceholder')}
            onInput={(ev) => setDiscordHandle((ev.target as HTMLInputElement).value)}
          />
        </div>
      </div>

      <div class="contact-field">
        <label class="contact-label" for="contact-subject">
          {t('contact.subjectLabel')}
        </label>
        <input
          id="contact-subject"
          name="subject"
          type="text"
          class="contact-input"
          required
          minLength={3}
          maxLength={100}
          disabled={isSubmitting}
          value={subject}
          placeholder={t('contact.subjectPlaceholder')}
          onInput={(ev) => setSubject((ev.target as HTMLInputElement).value)}
        />
      </div>

      <div class="contact-field">
        <label class="contact-label" for="contact-message">
          {t('contact.messageLabel')}
        </label>
        <textarea
          id="contact-message"
          name="message"
          class="contact-input contact-textarea"
          rows={5}
          required
          minLength={10}
          maxLength={MAX_MESSAGE_CHARS}
          disabled={isSubmitting}
          value={message}
          placeholder={t('contact.messagePlaceholder')}
          onInput={(ev) => setMessage((ev.target as HTMLTextAreaElement).value)}
        />
        <div class="contact-field-meta">
          <span>{t('contact.charCount', { n: message.length, max: MAX_MESSAGE_CHARS })}</span>
        </div>
      </div>

      <div class="contact-turnstile-wrap">
        <p
          class={`contact-verify-status${turnstileStatus === 'ready' ? ' is-ready' : ''}`}
          role="status"
          aria-live="polite"
        >
          {t(getVerifyStatusKey(turnstileStatus))}
        </p>
        <div class="contact-turnstile-slot" ref={turnstileBoxRef} />
      </div>

      {errorMsg && (
        <p class="contact-alert" role="alert">
          {errorMsg}
        </p>
      )}

      <div class="contact-actions">
        <button type="submit" class="btn btn-primary" disabled={isSubmitting}>
          {isSubmitting ? t('contact.submitting') : t('contact.submit')}
        </button>
      </div>
    </form>
  );
}
