import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  GUEST_MESSAGE_MAX_DEFAULT,
  GuestThreadResponseSchema,
  computeGuestPollDelayMs,
  type GuestThreadMessage,
  type GuestThreadResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import ChatPeek from './ChatPeek';

export interface GuestChatProps {
  locale: Locale;
  rulesHref: string;
  turnstileSiteKey?: string | undefined;
  maxChars?: number;
  timezone?: string;
  enablePeek?: boolean;
}

interface TurnstileRenderOptions {
  sitekey: string;
  theme?: 'dark' | 'light' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  appearance?: 'always' | 'execute' | 'interaction-only';
  language?: string;
  callback: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  'before-interactive-callback'?: () => void;
  'after-interactive-callback'?: () => void;
}

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
      reset: (widgetId?: string) => void;
      remove?: (widgetId?: string) => void;
    };
  }
}

type TurnstileStatus = 'idle' | 'checking' | 'interactive' | 'ready' | 'error';

const QUICK_CHIPS: readonly MessageKey[] = [
  'ask.quick.games',
  'ask.quick.join',
  'ask.quick.online',
];

const QUIET_THRESHOLD_MS = 2 * 60 * 1000;

function formatMsgTime(iso: string, locale: Locale, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(date);
  } catch {
    return '';
  }
}

function formatBubbleAuthor(msg: GuestThreadMessage, t: (key: MessageKey) => string): string {
  if (msg.authorKind === 'guest') {
    return `${t('ask.role.guest')} · ${msg.authorName}`;
  }
  if (msg.authorKind === 'owner') {
    return `${t('ask.role.member')} · ${t('ask.role.owner')}`;
  }
  if (msg.authorKind === 'staff') {
    return `${t('ask.role.member')} · ${t('ask.role.staff')}`;
  }
  return `${t('ask.role.member')} · ${msg.authorName}`;
}

/** Interactive Tanya dulu guest chat island (TB-004 / BW-04). */
export default function GuestChat({
  locale,
  rulesHref,
  turnstileSiteKey,
  maxChars = GUEST_MESSAGE_MAX_DEFAULT,
  timezone = 'Asia/Jakarta',
  enablePeek = false,
}: GuestChatProps) {
  const t = createTranslator(locale);
  const [activeMode, setActiveMode] = useState<'live' | 'peek'>('live');
  const [swapTick, setSwapTick] = useState(0);
  const [thread, setThread] = useState<GuestThreadResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const [sessionNickname, setSessionNickname] = useState<string | null>(null);
  const [nicknameInput, setNicknameInput] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileStatus, setTurnstileStatus] = useState<TurnstileStatus>('idle');
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastGuestSentAt, setLastGuestSentAt] = useState<number | null>(null);
  const [showQuietHint, setShowQuietHint] = useState(false);

  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const threadListRef = useRef<HTMLDivElement | null>(null);
  const messageInputRef = useRef<HTMLInputElement | null>(null);
  const nicknameInputRef = useRef<HTMLInputElement | null>(null);
  const hasLoadedThreadRef = useRef(false);
  const pollsUsedRef = useRef(0);
  const lastTypedAtRef = useRef(0);
  const lastInteractionAtRef = useRef(Date.now());
  const pollTimerRef = useRef<number | null>(null);

  const loadThread = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/guest/thread', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!response.ok) {
        throw new Error(`Thread HTTP ${response.status}`);
      }
      const raw: unknown = await response.json();
      const parsed = GuestThreadResponseSchema.parse(raw);
      hasLoadedThreadRef.current = true;
      setThread(parsed);
      setUnavailable(false);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (!hasLoadedThreadRef.current) {
        setUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadThread(controller.signal);
    return () => controller.abort();
  }, [loadThread]);

  // Adaptive polling schedule (4 s / 10 s / 30 s / pause hidden / stop after 15 min or 120 polls).
  useEffect(() => {
    function scheduleNext() {
      const now = Date.now();
      const delay = computeGuestPollDelayMs({
        hidden: document.visibilityState !== 'visible',
        pollsUsed: pollsUsedRef.current,
        msSinceTyped: now - lastTypedAtRef.current,
        msSinceInteraction: now - lastInteractionAtRef.current,
      });
      if (delay === null) {
        return;
      }
      pollTimerRef.current = window.setTimeout(() => {
        pollsUsedRef.current += 1;
        void loadThread().finally(scheduleNext);
      }, delay);
    }

    scheduleNext();
    const onVisibility = () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
      if (document.visibilityState === 'visible') {
        void loadThread().finally(scheduleNext);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadThread]);

  // Render Turnstile on-demand inside the verification sheet with interaction-only appearance (FACTS.md #56).
  useEffect(() => {
    if (!verifyOpen || sessionNickname || activeMode !== 'live' || !turnstileSiteKey) {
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
        sitekey: turnstileSiteKey ?? '',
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
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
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
  }, [verifyOpen, sessionNickname, activeMode, turnstileSiteKey, locale]);

  useEffect(() => {
    if (verifyOpen) {
      nicknameInputRef.current?.focus();
    }
  }, [verifyOpen]);

  // Quiet state: after 2 minutes with no member reply after guest sends a message, show calm FAQ hint.
  useEffect(() => {
    if (!lastGuestSentAt || !thread) {
      setShowQuietHint(false);
      return;
    }
    const hasMemberReplyAfter = thread.messages.some(
      (msg) => msg.authorKind !== 'guest' && Date.parse(msg.createdAt) > lastGuestSentAt,
    );
    if (hasMemberReplyAfter) {
      setShowQuietHint(false);
      return;
    }
    const elapsed = Date.now() - lastGuestSentAt;
    if (elapsed >= QUIET_THRESHOLD_MS) {
      setShowQuietHint(true);
      return;
    }
    const timer = window.setTimeout(() => setShowQuietHint(true), QUIET_THRESHOLD_MS - elapsed);
    return () => window.clearTimeout(timer);
  }, [lastGuestSentAt, thread]);

  function markInteraction(typed: boolean) {
    const now = Date.now();
    lastInteractionAtRef.current = now;
    if (typed) {
      lastTypedAtRef.current = now;
    }
  }

  function closeVerifySheet() {
    setVerifyOpen(false);
    setPendingMessage(null);
    setErrorMsg(null);
    setTurnstileStatus('idle');
    window.setTimeout(() => messageInputRef.current?.focus(), 0);
  }

  async function sendGuestText(text: string): Promise<boolean> {
    markInteraction(true);
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const response = await fetch('/api/guest/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text }),
      });
      if (response.status === 401) {
        setSessionNickname(null);
        setPendingMessage(text);
        setVerifyOpen(true);
        setErrorMsg(t('state.sessionExpired'));
        return false;
      }
      if (response.status === 403) {
        setMuted(true);
        return false;
      }
      if (response.status === 429) {
        setErrorMsg(t('state.rateLimited'));
        return false;
      }
      if (response.status === 503) {
        void loadThread();
        setErrorMsg(t('state.unavailable'));
        return false;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        setErrorMsg(
          body.error?.message?.includes('Duplicate')
            ? t('ask.errorDuplicate')
            : t('ask.errorRejected'),
        );
        return false;
      }

      setMessageInput((prev) => (prev.trim() === text ? '' : prev));
      setLastGuestSentAt(Date.now());
      await loadThread();
      if (threadListRef.current) {
        threadListRef.current.scrollTop = threadListRef.current.scrollHeight;
      }
      return true;
    } catch {
      setErrorMsg(t('state.unavailable'));
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  function requestSend(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || submitting || isReadOnly) {
      return;
    }
    markInteraction(true);
    setErrorMsg(null);
    if (sessionNickname) {
      void sendGuestText(trimmed);
      return;
    }
    setPendingMessage(trimmed);
    setVerifyOpen(true);
  }

  async function handleVerifyAndSend(ev: Event) {
    ev.preventDefault();
    markInteraction(true);
    setErrorMsg(null);
    if (!turnstileSiteKey) {
      setErrorMsg(t('ask.turnstileMissing'));
      return;
    }
    if (!turnstileToken) {
      setErrorMsg(t('ask.turnstileRequired'));
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/guest/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: nicknameInput.trim(), turnstileToken }),
      });
      if (!response.ok) {
        setErrorMsg(response.status === 429 ? t('state.rateLimited') : t('ask.errorSession'));
        window.turnstile?.reset(widgetIdRef.current ?? undefined);
        setTurnstileToken('');
        setTurnstileStatus('checking');
        return;
      }
      const data = (await response.json()) as { ok: boolean; nickname: string };
      setSessionNickname(data.nickname);
      setVerifyOpen(false);
      setTurnstileStatus('idle');
      const queued = pendingMessage;
      setPendingMessage(null);
      if (queued) {
        setSubmitting(false);
        await sendGuestText(queued);
        return;
      }
      void loadThread();
    } catch {
      setErrorMsg(t('state.unavailable'));
    } finally {
      setSubmitting(false);
    }
  }

  const isClosed = Boolean(thread?.closed);
  const isStale = Boolean(thread?.stale);
  const isReadOnly = isClosed || isStale || muted || unavailable;
  const swapClass = swapTick === 0 ? '' : swapTick % 2 === 1 ? 'ask-swap-a' : 'ask-swap-b';

  const switchMode = (nextMode: 'live' | 'peek') => {
    if (nextMode === activeMode) {
      return;
    }
    setActiveMode(nextMode);
    setSwapTick((prev) => prev + 1);
  };

  const handleTabKeyDown = (ev: KeyboardEvent, current: 'live' | 'peek') => {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      const next = current === 'live' ? 'peek' : 'live';
      switchMode(next);
      document.getElementById(`ask-tab-${next}`)?.focus();
    }
  };

  const verifyStatusText =
    turnstileStatus === 'ready'
      ? t('ask.verifyReady')
      : turnstileStatus === 'interactive'
        ? t('ask.verifyInteractive')
        : turnstileStatus === 'error'
          ? t('ask.verifyError')
          : turnstileSiteKey
            ? t('ask.verifyChecking')
            : t('ask.turnstileMissing');

  return (
    <div class="ask-layout">
      <div class="ask-intro">
        <h2 class="ask-heading">{t('ask.heading')}</h2>
        <p class="ask-desc">{t('ask.body')}</p>
        <div class="ask-rules-block">
          <p class="ask-rule-line">{t('ask.rulesLine')}</p>
          <p class="ask-rule-line">{t('ask.rulesLineSecondary')}</p>
          <a class="ask-rules-link" href={rulesHref}>
            {t('ask.rulesLink')}
          </a>
        </div>
      </div>

      <div class="ask-window">
        {enablePeek && (
          <div class="ask-tabs" role="tablist" aria-label={t('ask.tabsLabel')}>
            <button
              id="ask-tab-live"
              type="button"
              role="tab"
              aria-selected={activeMode === 'live'}
              aria-controls="ask-panel-live"
              tabIndex={activeMode === 'live' ? 0 : -1}
              class={`ask-tab-btn${activeMode === 'live' ? ' is-active' : ''}`}
              onClick={() => switchMode('live')}
              onKeyDown={(ev) => handleTabKeyDown(ev, 'live')}
            >
              {t('ask.tab.live')}
            </button>
            <button
              id="ask-tab-peek"
              type="button"
              role="tab"
              aria-selected={activeMode === 'peek'}
              aria-controls="ask-panel-peek"
              tabIndex={activeMode === 'peek' ? 0 : -1}
              class={`ask-tab-btn${activeMode === 'peek' ? ' is-active' : ''}`}
              onClick={() => switchMode('peek')}
              onKeyDown={(ev) => handleTabKeyDown(ev, 'peek')}
            >
              {t('ask.tab.peek')}
            </button>
          </div>
        )}

        {enablePeek && activeMode === 'peek' ? (
          <div
            id="ask-panel-peek"
            role="tabpanel"
            aria-labelledby="ask-tab-peek"
            class={`ask-panel ${swapClass}`.trim()}
          >
            <ChatPeek locale={locale} timezone={timezone} embedded />
          </div>
        ) : (
          <div
            id="ask-panel-live"
            role={enablePeek ? 'tabpanel' : undefined}
            aria-labelledby={enablePeek ? 'ask-tab-live' : undefined}
            class={`ask-panel ${swapClass}`.trim()}
          >
            {isClosed && (
              <div class="ask-banner" role="status">
                <span>{t('state.guestClosed')}</span>
              </div>
            )}

            {muted && (
              <div class="ask-banner" role="status">
                <span>{t('state.guestMuted')}</span>
              </div>
            )}

            {isStale && (
              <div class="ask-banner" role="status">
                <span>{t('state.unavailable')}</span>
              </div>
            )}

            {!loading && unavailable && !thread && (
              <div class="ask-banner" role="status">
                <span>{t('state.unavailable')}</span>
                <button type="button" class="btn btn-secondary" onClick={() => void loadThread()}>
                  {t('live.retry')}
                </button>
              </div>
            )}

            <div class="ask-thread" ref={threadListRef} aria-live="polite">
              {loading && (
                <p class="ask-empty" role="status">
                  {t('ask.loading')}
                </p>
              )}

              {!loading && thread && thread.messages.length === 0 && (
                <p class="ask-empty">{t('ask.emptyThread')}</p>
              )}

              {!loading &&
                thread &&
                thread.messages.map((msg) => {
                  const isGuest = msg.authorKind === 'guest';
                  const timeLabel = formatMsgTime(msg.createdAt, locale, timezone);
                  return (
                    <div
                      key={msg.id}
                      class={`ask-bubble ${isGuest ? 'ask-bubble--guest' : 'ask-bubble--resident'}`}
                    >
                      <div class="ask-bubble-meta">
                        <span>{formatBubbleAuthor(msg, t)}</span>
                        {timeLabel && <span class="ask-bubble-time">{timeLabel}</span>}
                      </div>
                      <p class="ask-bubble-text">{msg.content}</p>
                    </div>
                  );
                })}
            </div>

            {showQuietHint && (
              <div class="ask-quiet-box" role="status">
                <p>{t('ask.quietNotice')}</p>
                <a href="#isi">{t('nav.inside')}</a>
              </div>
            )}

            {!isReadOnly && !verifyOpen && (
              <>
                <div class="ask-quick-row" role="group" aria-label={t('ask.quickLabel')}>
                  {QUICK_CHIPS.map((key) => {
                    const label = t(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        class="ask-quick-chip"
                        disabled={submitting}
                        onClick={() => requestSend(label)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <form
                  class="ask-composer"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    requestSend(messageInput);
                  }}
                >
                  <label class="sr-only" for="guest-message">
                    {t('ask.inputLabel')}
                  </label>
                  <div class="ask-composer-row">
                    <input
                      id="guest-message"
                      ref={messageInputRef}
                      type="text"
                      class="ask-composer-input"
                      maxLength={maxChars}
                      required
                      value={messageInput}
                      placeholder={t('ask.inputPlaceholder')}
                      onInput={(ev) => {
                        markInteraction(true);
                        setMessageInput((ev.target as HTMLInputElement).value);
                      }}
                    />
                    <button type="submit" class="ask-send-btn" disabled={submitting}>
                      {submitting ? t('ask.sending') : t('ask.send')}
                    </button>
                  </div>
                  {(sessionNickname || messageInput.length > 0) && (
                    <div class="ask-composer-meta">
                      <span>
                        {sessionNickname ? `${t('ask.role.guest')} · ${sessionNickname}` : ''}
                      </span>
                      {messageInput.length > 0 && (
                        <span>{t('ask.charCount', { n: messageInput.length, max: maxChars })}</span>
                      )}
                    </div>
                  )}
                </form>
              </>
            )}

            {!isReadOnly && verifyOpen && !sessionNickname && (
              <form
                class="ask-verify-sheet"
                onSubmit={(ev) => void handleVerifyAndSend(ev)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Escape') {
                    ev.preventDefault();
                    closeVerifySheet();
                  }
                }}
              >
                <div class="ask-verify-head">
                  <p class="ask-verify-title">{t('ask.verifyHeading')}</p>
                  <button type="button" class="ask-verify-cancel" onClick={closeVerifySheet}>
                    {t('ask.verifyCancel')}
                  </button>
                </div>

                {pendingMessage && <p class="ask-verify-draft">“{pendingMessage}”</p>}

                <label class="sr-only" for="guest-nickname">
                  {t('ask.nicknameLabel')}
                </label>
                <div class="ask-composer-row">
                  <input
                    id="guest-nickname"
                    ref={nicknameInputRef}
                    type="text"
                    class="ask-composer-input"
                    minLength={3}
                    maxLength={20}
                    required
                    value={nicknameInput}
                    placeholder={t('ask.nicknamePlaceholder')}
                    onInput={(ev) => {
                      markInteraction(true);
                      setNicknameInput((ev.target as HTMLInputElement).value);
                    }}
                  />
                  <button type="submit" class="ask-send-btn" disabled={submitting}>
                    {submitting ? t('ask.sending') : t('ask.send')}
                  </button>
                </div>

                <div class="ask-turnstile-wrap">
                  <p
                    class={`ask-verify-status${turnstileStatus === 'ready' ? ' is-ready' : ''}`}
                    role="status"
                    aria-live="polite"
                  >
                    {verifyStatusText}
                  </p>
                  {turnstileSiteKey && <div class="ask-turnstile-slot" ref={turnstileBoxRef} />}
                </div>
              </form>
            )}

            {errorMsg && (
              <p class="ask-error" role="alert">
                {errorMsg}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
