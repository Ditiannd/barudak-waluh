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

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: { sitekey: string; callback: (token: string) => void; theme?: 'dark' },
      ) => string;
      reset: (widgetId?: string) => void;
    };
  }
}

const ROLE_BADGE_KEYS: Record<GuestThreadMessage['authorKind'], MessageKey> = {
  guest: 'ask.role.guest',
  owner: 'ask.role.owner',
  staff: 'ask.role.staff',
  member: 'ask.role.member',
};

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
  const [messageInput, setMessageInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastGuestSentAt, setLastGuestSentAt] = useState<number | null>(null);
  const [showQuietHint, setShowQuietHint] = useState(false);

  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const pollsUsedRef = useRef(0);
  const lastTypedAtRef = useRef(0);
  const lastInteractionAtRef = useRef(Date.now());
  const pollTimerRef = useRef<number | null>(null);

  const loadThread = useCallback(
    async (signal?: AbortSignal) => {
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
        setThread(parsed);
        setUnavailable(false);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        setUnavailable((prev) => prev || thread === null);
      } finally {
        setLoading(false);
      }
    },
    [thread],
  );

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

  // Load Turnstile script cleanly when PUBLIC_TURNSTILE_SITE_KEY is configured.
  useEffect(() => {
    if (sessionNickname || !turnstileSiteKey || !turnstileBoxRef.current) {
      return;
    }
    const sitekey = turnstileSiteKey;
    function renderWidget() {
      if (window.turnstile && turnstileBoxRef.current && !widgetIdRef.current) {
        widgetIdRef.current = window.turnstile.render(turnstileBoxRef.current, {
          sitekey,
          theme: 'dark',
          callback: (token: string) => setTurnstileToken(token),
        });
      }
    }
    if (window.turnstile) {
      renderWidget();
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
    );
    if (existing) {
      existing.addEventListener('load', renderWidget, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.addEventListener('load', renderWidget, { once: true });
    document.head.appendChild(script);
  }, [sessionNickname, turnstileSiteKey]);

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

  async function handleStartSession(ev: Event) {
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
        if (response.status === 429) {
          setErrorMsg(t('state.rateLimited'));
        } else {
          setErrorMsg(t('ask.errorSession'));
        }
        window.turnstile?.reset(widgetIdRef.current ?? undefined);
        setTurnstileToken('');
        return;
      }
      const data = (await response.json()) as { ok: boolean; nickname: string };
      setSessionNickname(data.nickname);
      void loadThread();
    } catch {
      setErrorMsg(t('state.unavailable'));
    } finally {
      setSubmitting(false);
    }
  }

  async function sendGuestText(text: string) {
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
        setErrorMsg(t('state.sessionExpired'));
        return;
      }
      if (response.status === 403) {
        setMuted(true);
        return;
      }
      if (response.status === 429) {
        setErrorMsg(t('state.rateLimited'));
        return;
      }
      if (response.status === 503) {
        void loadThread();
        setErrorMsg(t('state.unavailable'));
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        setErrorMsg(
          body.error?.message?.includes('Duplicate')
            ? t('ask.errorDuplicate')
            : t('ask.errorRejected'),
        );
        return;
      }

      setMessageInput('');
      setLastGuestSentAt(Date.now());
      await loadThread();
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

  return (
    <div class="ask-wrap">
      <div class="ask-top-bar">
        <div class="ask-header">
          <h2>{t('ask.heading')}</h2>
          <p>{t('ask.body')}</p>
          <div class="ask-rules-row">
            <span>{t('ask.rulesLine')}</span>
            <a href={rulesHref}>{t('ask.rulesLink')}</a>
          </div>
        </div>

        {enablePeek && (
          <div class="ask-tablist" role="tablist" aria-label={t('ask.tabsLabel')}>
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
      </div>

      {enablePeek && activeMode === 'peek' ? (
        <div
          id="ask-panel-peek"
          role="tabpanel"
          aria-labelledby="ask-tab-peek"
          class={swapClass || undefined}
        >
          <ChatPeek locale={locale} timezone={timezone} />
        </div>
      ) : (
        <div
          id="ask-panel-live"
          role={enablePeek ? 'tabpanel' : undefined}
          aria-labelledby={enablePeek ? 'ask-tab-live' : undefined}
          class={`card ask-card ${swapClass}`.trim()}
        >
          <div class="ask-card-head">
            <span class="ask-channel-pill">
              <span class="live-dot" aria-hidden="true" />
              <span>{t('ask.channelBadge')}</span>
            </span>
          </div>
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

          {loading && (
            <div role="status">
              <p>{t('ask.loading')}</p>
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

          {thread && (
            <div class="ask-thread" aria-live="polite">
              {thread.messages.length === 0 ? (
                <p>{t('ask.emptyThread')}</p>
              ) : (
                thread.messages.map((msg) => (
                  <div
                    key={msg.id}
                    class={`ask-msg${msg.authorKind === 'guest' ? ' is-guest' : ''}`}
                  >
                    <div class="ask-msg-meta">
                      <span class="ask-msg-author">{msg.authorName}</span>
                      <span
                        class={`ask-role-badge${
                          msg.authorKind === 'owner'
                            ? ' is-owner'
                            : msg.authorKind === 'staff'
                              ? ' is-staff'
                              : ''
                        }`}
                      >
                        {t(ROLE_BADGE_KEYS[msg.authorKind])}
                      </span>
                      <span class="ask-msg-time">
                        {formatMsgTime(msg.createdAt, locale, timezone)}
                      </span>
                    </div>
                    <p class="ask-msg-text">{msg.content}</p>
                  </div>
                ))
              )}
            </div>
          )}

          {showQuietHint && (
            <div class="ask-quiet-box" role="status">
              <p>{t('ask.quietNotice')}</p>
              <a href="#isi">{t('nav.inside')}</a>
            </div>
          )}

          {!isReadOnly && !sessionNickname && (
            <form class="ask-field-stack" onSubmit={(ev) => void handleStartSession(ev)}>
              <label class="ask-field-label" for="guest-nickname">
                {t('ask.nicknameLabel')}
              </label>
              <div class="ask-form-row">
                <input
                  id="guest-nickname"
                  type="text"
                  class="input"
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
                <button type="submit" class="btn btn-primary" disabled={submitting}>
                  {submitting ? t('ask.sending') : t('ask.startSession')}
                </button>
              </div>
              {turnstileSiteKey && <div ref={turnstileBoxRef} />}
            </form>
          )}

          {!isReadOnly && sessionNickname && (
            <form
              class="ask-field-stack"
              onSubmit={(ev) => {
                ev.preventDefault();
                void sendGuestText(messageInput);
              }}
            >
              <label class="ask-field-label" for="guest-message">
                {t('ask.inputLabel')}
              </label>
              <div class="ask-form-row">
                <input
                  id="guest-message"
                  type="text"
                  class="input"
                  maxLength={maxChars}
                  required
                  value={messageInput}
                  placeholder={t('ask.inputPlaceholder')}
                  onInput={(ev) => {
                    markInteraction(true);
                    setMessageInput((ev.target as HTMLInputElement).value);
                  }}
                />
                <button type="submit" class="btn btn-primary" disabled={submitting}>
                  {submitting ? t('ask.sending') : t('ask.send')}
                </button>
              </div>
              <div class="ask-char-meta">
                <span>{t('ask.charCount', { n: messageInput.length, max: maxChars })}</span>
              </div>

              <div class="ask-quick-row" role="group" aria-label={t('ask.quickLabel')}>
                {QUICK_CHIPS.map((key) => {
                  const label = t(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      class="ask-quick-chip"
                      disabled={submitting}
                      onClick={() => void sendGuestText(label)}
                    >
                      {label}
                    </button>
                  );
                })}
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
  );
}
