import { useEffect, useRef, useState } from 'preact/hooks';
import { createTranslator, type Locale } from '../i18n';

export interface JoinSectionProps {
  inviteUrl: string;
  locale: Locale;
}

type CopyState = 'idle' | 'copied' | 'failed';

const RESET_DELAY_MS = 2500;

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea fallback when clipboard API is blocked.
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.className = 'sr-only';
  document.body.appendChild(textarea);
  textarea.select();

  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

/**
 * Full-width Dark Red Join section island (BW-09, R1 copy button only).
 * Copies the configured Discord invite link with accessible live-region feedback.
 */
export default function JoinSection({ inviteUrl, locale }: JoinSectionProps) {
  const t = createTranslator(locale);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const ok = await copyTextToClipboard(inviteUrl);
    setCopyState(ok ? 'copied' : 'failed');

    if (ok) {
      timerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        timerRef.current = null;
      }, RESET_DELAY_MS);
    }
  }

  const isCopied = copyState === 'copied';
  const copyButtonLabel = isCopied ? t('join.copied') : t('join.copy');

  return (
    <div class="join-inner">
      <div class="join-copy-col">
        <h2 class="join-heading">{t('join.heading')}</h2>
        <p class="join-body">{t('join.body')}</p>
      </div>

      <div class="join-actions-col">
        <div class="join-chip-bar">
          <span class="join-invite-url" aria-label={t('join.inviteLabel')}>
            {inviteUrl}
          </span>
          <button
            type="button"
            class={`join-copy-btn${isCopied ? ' is-copied' : ''}`}
            onClick={() => {
              void handleCopy();
            }}
          >
            {copyButtonLabel}
          </button>
        </div>

        <a class="join-cta-btn" href={inviteUrl} target="_blank" rel="noopener noreferrer">
          {t('join.cta')}
        </a>

        <p
          class={copyState === 'failed' ? 'join-status-error' : 'sr-only'}
          role="status"
          aria-live="polite"
        >
          {copyState === 'copied'
            ? t('join.copiedStatus')
            : copyState === 'failed'
              ? t('join.copyFailed')
              : ''}
        </p>
      </div>
    </div>
  );
}
