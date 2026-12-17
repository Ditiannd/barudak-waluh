import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  AuthMeResponseSchema,
  EventRsvpMutationResponseSchema,
  EventsResponseSchema,
  MyEventRsvpsResponseSchema,
  buildEventIcs,
  buildEventIcsFilename,
  type EventsResponse,
  type PublicScheduledEvent,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface EventRsvpListProps {
  locale: Locale;
  timezone?: string;
  returnPath?: string;
}

function formatDateParts(
  iso: string,
  locale: Locale,
  timezone: string,
): {
  day: string;
  month: string;
  time: string;
} {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { day: '--', month: '---', time: '' };
  }
  const tag = locale === 'id' ? 'id-ID' : 'en-US';
  try {
    const day = new Intl.DateTimeFormat(tag, { day: '2-digit', timeZone: timezone }).format(parsed);
    const month = new Intl.DateTimeFormat(tag, { month: 'short', timeZone: timezone })
      .format(parsed)
      .toUpperCase();
    const time = new Intl.DateTimeFormat(tag, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(parsed);
    return { day, month, time };
  } catch {
    return { day: '--', month: '---', time: '' };
  }
}

function minutesSince(iso: string): number {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return 1;
  }
  return Math.max(1, Math.round((Date.now() - parsed) / 60_000));
}

/**
 * Upcoming Discord scheduled events list with per-member Ikut / Terdaftar RSVP toggle (TB-006 / BW-06).
 */
export default function EventRsvpList({
  locale,
  timezone = 'Asia/Jakarta',
  returnPath = '/',
}: EventRsvpListProps) {
  const t = createTranslator(locale);
  const [eventsData, setEventsData] = useState<EventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [joinedIds, setJoinedIds] = useState<Set<string>>(() => new Set());
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [loginPrompt, setLoginPrompt] = useState(false);
  const [mutationError, setMutationError] = useState(false);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(false);
    try {
      const eventsRes = await fetch('/api/events', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!eventsRes.ok) {
        throw new Error(`Events HTTP ${eventsRes.status}`);
      }
      const parsedEvents = EventsResponseSchema.safeParse(await eventsRes.json());
      if (!parsedEvents.success) {
        throw new Error('Invalid events payload');
      }
      setEventsData(parsedEvents.data);

      // Best-effort check for authenticated member session + stored RSVPs.
      const meRes = await fetch('/api/me', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (meRes.ok) {
        const parsedMe = AuthMeResponseSchema.safeParse(await meRes.json());
        if (parsedMe.success) {
          setCsrfToken(parsedMe.data.csrfToken);
          const rsvpsRes = await fetch('/api/events/rsvps', {
            headers: { Accept: 'application/json' },
            signal: signal ?? null,
          });
          if (rsvpsRes.ok) {
            const parsedRsvps = MyEventRsvpsResponseSchema.safeParse(await rsvpsRes.json());
            if (parsedRsvps.success) {
              setJoinedIds(new Set(parsedRsvps.data.rsvps.map((r) => r.eventId)));
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const handleToggleRsvp = async (event: PublicScheduledEvent) => {
    setMutationError(false);
    if (!csrfToken) {
      setLoginPrompt(true);
      return;
    }

    const currentlyJoined = joinedIds.has(event.id);
    setPendingId(event.id);
    try {
      const response = await fetch(`/api/events/${encodeURIComponent(event.id)}/rsvp`, {
        method: currentlyJoined ? 'DELETE' : 'POST',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
      });
      if (response.status === 401) {
        setCsrfToken(null);
        setLoginPrompt(true);
        return;
      }
      if (!response.ok) {
        setMutationError(true);
        return;
      }
      const parsed = EventRsvpMutationResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        setMutationError(true);
        return;
      }
      setJoinedIds((prev) => {
        const next = new Set(prev);
        if (parsed.data.joined) {
          next.add(event.id);
        } else {
          next.delete(event.id);
        }
        return next;
      });
    } catch {
      setMutationError(true);
    } finally {
      setPendingId(null);
    }
  };

  const handleDownloadIcs = (event: PublicScheduledEvent) => {
    try {
      const siteUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
      const ics = buildEventIcs({ event, siteUrl });
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildEventIcsFilename(event);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 0);
    } catch {
      // Ignore client download errors on malformed dates or restricted environments.
    }
  };

  const loginHref = `/auth/login?return_to=${encodeURIComponent(returnPath)}`;

  return (
    <div class="events-rsvp-panel">
      <div class="events-rsvp-head">
        <h2 class="events-rsvp-heading">{t('events.heading')}</h2>
        <p class="events-rsvp-helper">{t('events.helper')}</p>
      </div>

      {loginPrompt ? (
        <div class="events-rsvp-notice" role="status">
          <span>{t('state.loginRequired')}</span>
          <a href={loginHref} class="events-rsvp-login-link">
            {t('events.loginCta')}
          </a>
        </div>
      ) : null}

      {mutationError ? (
        <p class="events-rsvp-error" role="alert">
          {t('events.errorUpdate')}
        </p>
      ) : null}

      {loading && !eventsData ? (
        <p class="events-rsvp-state" role="status" aria-live="polite">
          {t('events.loading')}
        </p>
      ) : null}

      {!loading && error && !eventsData ? (
        <div class="events-rsvp-state events-rsvp-state--error" role="alert">
          <p>{t('state.unavailable')}</p>
          <button
            type="button"
            class="events-rsvp-btn events-rsvp-btn--primary"
            onClick={() => {
              void loadAll();
            }}
          >
            {t('events.retry')}
          </button>
        </div>
      ) : null}

      {eventsData && eventsData.stale ? (
        <p class="events-rsvp-notice" role="status">
          {t('state.outdated', { n: minutesSince(eventsData.updatedAt) })}
        </p>
      ) : null}

      {eventsData && eventsData.events.length === 0 ? (
        <p class="events-rsvp-state">{t('events.empty')}</p>
      ) : null}

      {eventsData && eventsData.events.length > 0 ? (
        <ul class="events-rsvp-list">
          {eventsData.events.map((event) => {
            const parts = formatDateParts(event.scheduledStartTime, locale, timezone);
            const joined = joinedIds.has(event.id);
            const isPending = pendingId === event.id;
            return (
              <li key={event.id} class="events-rsvp-card">
                <div class="events-rsvp-date" aria-hidden="true">
                  <span class="events-rsvp-day">{parts.day}</span>
                  <span class="events-rsvp-month">{parts.month}</span>
                </div>
                <div class="events-rsvp-body">
                  <div class="events-rsvp-meta-row">
                    <span
                      class={
                        event.status === 'active'
                          ? 'events-rsvp-tag events-rsvp-tag--active'
                          : 'events-rsvp-tag'
                      }
                    >
                      {event.status === 'active'
                        ? t('events.activeBadge')
                        : t('events.scheduledBadge')}
                    </span>
                    <time class="events-rsvp-time" dateTime={event.scheduledStartTime}>
                      {parts.time}
                    </time>
                    {event.location ? <span class="events-rsvp-loc">{event.location}</span> : null}
                  </div>
                  <h3 class="events-rsvp-title">{event.name}</h3>
                  {event.description ? <p class="events-rsvp-desc">{event.description}</p> : null}
                </div>
                <div class="events-rsvp-actions">
                  <button
                    type="button"
                    class={
                      joined
                        ? 'events-rsvp-btn events-rsvp-btn--joined'
                        : 'events-rsvp-btn events-rsvp-btn--primary'
                    }
                    aria-pressed={joined}
                    aria-busy={isPending}
                    disabled={isPending}
                    onClick={() => {
                      void handleToggleRsvp(event);
                    }}
                  >
                    {joined ? t('events.joined') : t('events.join')}
                  </button>
                  <button
                    type="button"
                    class="events-rsvp-btn events-rsvp-btn--secondary"
                    aria-label={t('events.addToCalendarAria', { name: event.name })}
                    onClick={() => {
                      handleDownloadIcs(event);
                    }}
                  >
                    {t('events.addToCalendar')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
