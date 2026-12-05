import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AuthMeResponseSchema,
  CONSENT_SCOPES,
  DEFAULT_PROFILE_ACCENT,
  EventsResponseSchema,
  MemberProfileResponseSchema,
  MyEventRsvpsResponseSchema,
  MyReportsResponseSchema,
  PROFILE_ACCENTS,
  type AuthMeResponse,
  type ConsentMap,
  type ConsentScope,
  type EventRsvpItem,
  type MyReportItem,
  type ProfileAccent,
  type PublicScheduledEvent,
  type QueueKind,
  type QueueStatus,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import {
  FAVOURITE_GAME_MAX_CHARS,
  MEMBER_CARD_HEIGHT,
  MEMBER_CARD_WIDTH,
  buildMemberCardFilename,
  exportMemberCardPng,
  renderMemberCardCanvas,
  type MemberCardRenderData,
} from '../lib/member-card';
import BirthdaysCard from './BirthdaysCard';
import GiveawaysBoard from './GiveawaysBoard';
import IdeasBoard from './IdeasBoard';
import MabarBoard from './MabarBoard';
import MotwCard from './MotwCard';
import MyActivityCard from './MyActivityCard';
import OwnerPanel from './OwnerPanel';
import PlaylistBoard from './PlaylistBoard';
import ShowcaseBoard from './ShowcaseBoard';
import StaffPanel from './StaffPanel';
import WelcomeChecklist from './WelcomeChecklist';

export interface MemberDashboardProps {
  locale: Locale;
  timezone?: string;
  siteName?: string;
  homeHref?: string;
  altHref?: string;
}

const ACCENT_LABEL_KEYS: Record<ProfileAccent, MessageKey> = {
  red: 'dashboard.profile.accent.red',
  charcoal: 'dashboard.profile.accent.charcoal',
  amber: 'dashboard.profile.accent.amber',
  green: 'dashboard.profile.accent.green',
};

const CONSENT_LABEL_KEYS: Record<ConsentScope, MessageKey> = {
  guest_chat_anon: 'dashboard.privacy.guest_chat_anon',
  peek_messages: 'dashboard.privacy.peek_messages',
  song_and_game: 'dashboard.privacy.song_and_game',
  booster_wall: 'dashboard.privacy.booster_wall',
  live_badge: 'dashboard.privacy.live_badge',
};

const REPORT_KIND_KEYS: Record<QueueKind, MessageKey> = {
  report: 'dashboard.reports.kind.report',
  appeal: 'dashboard.reports.kind.appeal',
  ticket: 'dashboard.reports.kind.ticket',
};

const REPORT_STATUS_KEYS: Record<QueueStatus, MessageKey> = {
  new: 'dashboard.reports.status.new',
  working: 'dashboard.reports.status.working',
  done: 'dashboard.reports.status.done',
};

function getRoleLabelKey(role: AuthMeResponse['user']['role']): MessageKey {
  if (role === 'owner') {
    return 'dashboard.role.owner';
  }
  if (role === 'staff') {
    return 'dashboard.role.staff';
  }
  return 'dashboard.role.member';
}

function formatDate(iso: string | null, locale: Locale, timezone: string): string | null {
  if (!iso) {
    return null;
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: timezone,
    }).format(parsed);
  } catch {
    return null;
  }
}

/**
 * Interactive Member Dashboard island (TB-009 / BW-10).
 * P1 sections: Profil, Privasi, Event saya, Data saya.
 */
export default function MemberDashboard({
  locale,
  timezone = 'Asia/Jakarta',
  siteName = 'Barudak Waluh',
  homeHref = locale === 'en' ? '/en' : '/',
  altHref = locale === 'en' ? '/dashboard' : '/en/dashboard',
}: MemberDashboardProps) {
  const t = createTranslator(locale);
  const dashboardPath = locale === 'en' ? '/en/dashboard' : '/dashboard';
  const loginHref = `/auth/login?return_to=${encodeURIComponent(dashboardPath)}`;

  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [accent, setAccent] = useState<ProfileAccent>(DEFAULT_PROFILE_ACCENT);
  const [consents, setConsents] = useState<ConsentMap>({
    guest_chat_anon: false,
    peek_messages: false,
    song_and_game: false,
    booster_wall: false,
    live_badge: false,
  });
  const [rsvps, setRsvps] = useState<EventRsvpItem[]>([]);
  const [myReports, setMyReports] = useState<MyReportItem[]>([]);
  const [eventMap, setEventMap] = useState<Record<string, PublicScheduledEvent>>({});

  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteState, setDeleteState] = useState<
    'idle' | 'working' | 'fresh_login' | 'error' | 'done'
  >('idle');
  const [favouriteGame, setFavouriteGame] = useState('');
  const [cardStatus, setCardStatus] = useState<'idle' | 'downloaded' | 'shared' | 'error'>('idle');
  const cardCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const flashSaved = useCallback(() => {
    setSaveError(false);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 2500);
  }, []);

  const loadDashboard = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const meRes = await fetch('/api/me', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!meRes.ok) {
        setMe(null);
        return;
      }
      const parsedMe = AuthMeResponseSchema.safeParse(await meRes.json());
      if (!parsedMe.success) {
        setMe(null);
        return;
      }
      setMe(parsedMe.data);

      const [profileRes, rsvpsRes, eventsRes, reportsRes] = await Promise.all([
        fetch('/api/profile', { headers: { Accept: 'application/json' }, signal: signal ?? null }),
        fetch('/api/events/rsvps', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/events', { headers: { Accept: 'application/json' }, signal: signal ?? null }),
        fetch('/api/my/reports', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
      ]);

      if (profileRes.ok) {
        const parsedProfile = MemberProfileResponseSchema.safeParse(await profileRes.json());
        if (parsedProfile.success) {
          setAccent(parsedProfile.data.accent);
          setConsents(parsedProfile.data.consents);
        }
      }
      if (rsvpsRes.ok) {
        const parsedRsvps = MyEventRsvpsResponseSchema.safeParse(await rsvpsRes.json());
        if (parsedRsvps.success) {
          setRsvps(parsedRsvps.data.rsvps);
        }
      }
      if (eventsRes.ok) {
        const parsedEvents = EventsResponseSchema.safeParse(await eventsRes.json());
        if (parsedEvents.success) {
          const map: Record<string, PublicScheduledEvent> = {};
          for (const ev of parsedEvents.data.events) {
            map[ev.id] = ev;
          }
          setEventMap(map);
        }
      }
      if (reportsRes.ok) {
        const parsedReports = MyReportsResponseSchema.safeParse(await reportsRes.json());
        if (parsedReports.success) {
          setMyReports(parsedReports.data.items);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDashboard(controller.signal);
    return () => controller.abort();
  }, [loadDashboard]);

  const handleAccentChange = async (nextAccent: ProfileAccent) => {
    if (!me) {
      return;
    }
    setSaveError(false);
    const prevAccent = accent;
    setAccent(nextAccent);
    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': me.csrfToken,
        },
        body: JSON.stringify({ accent: nextAccent }),
      });
      if (!res.ok) {
        setAccent(prevAccent);
        setSaveError(true);
        return;
      }
      flashSaved();
    } catch {
      setAccent(prevAccent);
      setSaveError(true);
    }
  };

  const handleConsentToggle = async (scope: ConsentScope) => {
    if (!me) {
      return;
    }
    setSaveError(false);
    const nextValue = !consents[scope];
    setConsents((prev) => ({ ...prev, [scope]: nextValue }));
    try {
      const res = await fetch('/api/consent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': me.csrfToken,
        },
        body: JSON.stringify({ scope, granted: nextValue }),
      });
      if (!res.ok) {
        setConsents((prev) => ({ ...prev, [scope]: !nextValue }));
        setSaveError(true);
        return;
      }
      flashSaved();
    } catch {
      setConsents((prev) => ({ ...prev, [scope]: !nextValue }));
      setSaveError(true);
    }
  };

  const handleCancelRsvp = async (eventId: string) => {
    if (!me) {
      return;
    }
    setSaveError(false);
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/rsvp`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': me.csrfToken,
        },
      });
      if (!res.ok) {
        setSaveError(true);
        return;
      }
      setRsvps((prev) => prev.filter((item) => item.eventId !== eventId));
      flashSaved();
    } catch {
      setSaveError(true);
    }
  };

  const handleExportData = async () => {
    setExportError(false);
    try {
      const res = await fetch('/api/me/export', { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        setExportError(true);
        return;
      }
      const blob = new Blob([await res.text()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'barudak-waluh-data.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(true);
    }
  };

  const handleDeleteData = async () => {
    if (!me) {
      return;
    }
    setDeleteState('working');
    try {
      const res = await fetch('/api/me', {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': me.csrfToken,
        },
      });
      if (res.status === 401 || res.status === 403) {
        setDeleteState('fresh_login');
        return;
      }
      if (!res.ok) {
        setDeleteState('error');
        return;
      }
      setDeleteState('done');
      setMe(null);
      setConfirmDelete(false);
    } catch {
      setDeleteState('error');
    }
  };

  const handleLogout = async () => {
    if (!me) {
      return;
    }
    try {
      await fetch('/auth/logout', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': me.csrfToken,
        },
      });
    } finally {
      window.location.href = locale === 'en' ? '/en' : '/';
    }
  };

  const joinedDate = formatDate(me?.user.joinedAt ?? null, locale, timezone);

  const cardData = useMemo<MemberCardRenderData | null>(() => {
    if (!me) {
      return null;
    }
    return {
      displayName: me.user.displayName,
      roleLabel: t(getRoleLabelKey(me.user.role)),
      memberSinceLabel: joinedDate ? t('dashboard.card.memberSince', { date: joinedDate }) : null,
      favouriteGame,
      favouriteGameHeading: t('dashboard.card.favouriteGameLabel'),
      accent,
      siteName: 'Barudak Waluh',
      footerCaption: t('dashboard.card.footerCaption'),
    };
  }, [me, joinedDate, favouriteGame, accent, t]);

  useEffect(() => {
    if (!cardData || !cardCanvasRef.current) {
      return;
    }
    try {
      renderMemberCardCanvas(cardCanvasRef.current, cardData);
    } catch {
      setCardStatus('error');
    }
  }, [cardData]);

  const triggerPngDownload = (blob: Blob, displayName: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildMemberCardFilename(displayName);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadCard = async () => {
    if (!cardData) {
      return;
    }
    setCardStatus('idle');
    try {
      const blob = await exportMemberCardPng(cardData);
      triggerPngDownload(blob, cardData.displayName);
      setCardStatus('downloaded');
    } catch {
      setCardStatus('error');
    }
  };

  const handleShareCard = async () => {
    if (!cardData) {
      return;
    }
    setCardStatus('idle');
    try {
      const blob = await exportMemberCardPng(cardData);
      const filename = buildMemberCardFilename(cardData.displayName);
      const file = new File([blob], filename, { type: 'image/png' });
      const nav = navigator as Navigator & {
        canShare?: (data: { files: File[] }) => boolean;
        share?: (data: { files: File[]; title: string }) => Promise<void>;
      };
      if (nav.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
        await nav.share({ files: [file], title: cardData.siteName });
        setCardStatus('shared');
        return;
      }
      triggerPngDownload(blob, cardData.displayName);
      setCardStatus('downloaded');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setCardStatus('error');
    }
  };

  if (loading) {
    return (
      <div class="dash-single-wrap">
        <h1 class="dash-page-title">{t('dashboard.heading')}</h1>
        <section class="dash-card" role="status" aria-live="polite">
          <p class="dash-muted">{t('dashboard.loading')}</p>
        </section>
      </div>
    );
  }

  if (deleteState === 'done') {
    return (
      <div class="dash-single-wrap">
        <h1 class="dash-page-title">{t('dashboard.heading')}</h1>
        <section class="dash-card" role="status" aria-live="polite">
          <p class="dash-text">{t('dashboard.data.deleteDone')}</p>
        </section>
      </div>
    );
  }

  if (!me) {
    return (
      <div class="dash-single-wrap">
        <h1 class="dash-page-title">{t('dashboard.heading')}</h1>
        <section class="dash-card dash-login-card">
          <h2 class="dash-card-title">{t('dashboard.loginHeading')}</h2>
          <p class="dash-muted">{t('state.loginRequired')}</p>
          <a href={loginHref} class="dash-btn dash-btn--primary">
            {t('dashboard.loginCta')}
          </a>
        </section>
      </div>
    );
  }

  const isStaff = me.user.role === 'staff' || me.user.role === 'owner';
  const isOwner = me.user.role === 'owner';

  const navLinks = (
    <>
      <div class="dash-nav-group">
        <span class="dash-nav-group-label">{t('dashboard.nav.groupMember')}</span>
        <a class="dash-nav-link" href="#profil">
          {t('dashboard.nav.profile')}
        </a>
        <a class="dash-nav-link" href="#privasi">
          {t('dashboard.nav.privacy')}
        </a>
        <a class="dash-nav-link" href="#event-saya">
          {t('dashboard.nav.events')}
        </a>
        <a class="dash-nav-link" href="#data-saya">
          {t('dashboard.nav.data')}
        </a>
        <a class="dash-nav-link" href="#kartu-saya">
          {t('dashboard.nav.card')}
        </a>
        <a class="dash-nav-link" href="#ulang-tahun">
          {t('dashboard.nav.birthdays')}
        </a>
        <a class="dash-nav-link" href="#welcome-checklist">
          {t('dashboard.nav.welcome')}
        </a>
        <a class="dash-nav-link" href="#laporan-saya">
          {t('dashboard.nav.reports')}
        </a>
        <a class="dash-nav-link" href="#aktivitas-saya">
          {t('dashboard.nav.activity')}
        </a>
      </div>

      <div class="dash-nav-group">
        <span class="dash-nav-group-label">{t('dashboard.nav.groupCommunity')}</span>
        <a class="dash-nav-link" href="#komunitas-dashboard">
          {t('dashboard.nav.community')}
        </a>
      </div>

      {isStaff ? (
        <div class="dash-nav-group">
          <span class="dash-nav-group-label">{t('dashboard.nav.groupStaff')}</span>
          <a class="dash-nav-link" href="#staff-panel">
            {t('dashboard.nav.staff')}
          </a>
        </div>
      ) : null}

      {isOwner ? (
        <div class="dash-nav-group">
          <span class="dash-nav-group-label">{t('dashboard.nav.groupOwner')}</span>
          <a class="dash-nav-link" href="#owner-panel">
            {t('dashboard.nav.owner')}
          </a>
          <a class="dash-nav-link" href="#owner-site-content">
            {t('dashboard.nav.siteContent')}
          </a>
        </div>
      ) : null}
    </>
  );

  return (
    <div class="dash-workspace">
      <aside class="dash-sidebar" aria-label={t('dashboard.navLabel')}>
        <div class="dash-sidebar-brand-row">
          <a class="dash-brand" href={homeHref}>
            <svg class="dash-brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="10" fill="var(--rd)" />
              <path
                d="M16 7.5C16 6.2 17.1 5.2 18.4 5.2"
                stroke="var(--tx)"
                stroke-width="2"
                stroke-linecap="round"
              />
              <ellipse cx="11.5" cy="17.5" rx="4.5" ry="6.5" fill="var(--tx)" opacity="0.9" />
              <ellipse cx="20.5" cy="17.5" rx="4.5" ry="6.5" fill="var(--tx)" opacity="0.9" />
              <ellipse cx="16" cy="17.5" rx="4.5" ry="7" fill="var(--on-rd)" />
            </svg>
            <span>{siteName}</span>
          </a>

          <div class="dash-locale-switch" role="group" aria-label={t('nav.localeLabel')}>
            {locale === 'id' ? (
              <>
                <span class="dash-locale-active" aria-current="true">
                  {t('nav.localeId')}
                </span>
                <a class="dash-locale-link" href={altHref} aria-label={t('nav.switchLocale')}>
                  {t('nav.localeEn')}
                </a>
              </>
            ) : (
              <>
                <a class="dash-locale-link" href={altHref} aria-label={t('nav.switchLocale')}>
                  {t('nav.localeId')}
                </a>
                <span class="dash-locale-active" aria-current="true">
                  {t('nav.localeEn')}
                </span>
              </>
            )}
          </div>
        </div>

        <nav class="dash-sidebar-nav" aria-label={t('dashboard.navLabel')}>
          {navLinks}
        </nav>

        <div class="dash-sidebar-foot">
          <button
            type="button"
            class="dash-btn dash-btn--ghost dash-sidebar-btn"
            onClick={() => void handleLogout()}
          >
            {t('dashboard.logout')}
          </button>
          <a class="dash-btn dash-btn--secondary dash-sidebar-btn" href={homeHref}>
            {t('dashboard.backHome')}
          </a>
        </div>
      </aside>

      <div class="dash-content">
        <div class="dash-content-head">
          <div class="dash-heading-row">
            <h1 class="dash-page-title">{t('dashboard.heading')}</h1>
          </div>

          <div class="dash-status-bar" aria-live="polite">
            {savedFlash ? <span class="dash-saved-pill">{t('dashboard.saved')}</span> : null}
            {saveError ? <span class="dash-error-pill">{t('dashboard.saveError')}</span> : null}
          </div>
        </div>

        <details class="dash-mobile-nav">
          <summary class="dash-mobile-summary">{t('dashboard.menuOpen')}</summary>
          <nav class="dash-mobile-panel" aria-label={t('dashboard.navLabel')}>
            {navLinks}
            <button
              type="button"
              class="dash-btn dash-btn--ghost dash-sidebar-btn"
              onClick={() => void handleLogout()}
            >
              {t('dashboard.logout')}
            </button>
          </nav>
        </details>

        <div class="dash-grid-2">
          <section id="profil" class={`dash-card dash-profile-card dash-accent--${accent}`}>
            <div class="dash-profile-head">
              {me.user.avatarUrl ? (
                <img
                  src={me.user.avatarUrl}
                  alt=""
                  class="dash-avatar"
                  width="64"
                  height="64"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <span class="dash-avatar dash-avatar--fallback" aria-hidden="true">
                  {me.user.displayName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <div class="dash-profile-meta">
                <div class="dash-name-row">
                  <h2 class="dash-card-title">{me.user.displayName}</h2>
                  <span class="dash-role-tag">{t(getRoleLabelKey(me.user.role))}</span>
                </div>
                {joinedDate ? <p class="dash-muted">{joinedDate}</p> : null}
              </div>
            </div>

            <div class="dash-accent-group">
              <p class="dash-field-label dash-accent-heading">
                {t('dashboard.profile.accentLabel')}
              </p>
              <div class="dash-swatch-row">
                {PROFILE_ACCENTS.map((choice) => {
                  const label = t(ACCENT_LABEL_KEYS[choice]);
                  return (
                    <button
                      key={choice}
                      type="button"
                      class={`dash-swatch-btn dash-swatch-btn--${choice}${accent === choice ? ' is-active' : ''}`}
                      aria-pressed={accent === choice}
                      title={label}
                      onClick={() => {
                        void handleAccentChange(choice);
                      }}
                    >
                      <span
                        class={`dash-swatch-dot dash-swatch-dot--${choice}`}
                        aria-hidden="true"
                      />
                      <span class="sr-only">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section id="privasi" class="dash-card">
            <h2 class="dash-card-title">{t('dashboard.privacy.heading')}</h2>
            <p class="dash-muted">{t('dashboard.privacy.intro')}</p>
            <ul class="dash-switch-list">
              {CONSENT_SCOPES.map((scope) => {
                const enabled = consents[scope];
                const labelId = `dash-switch-label-${scope}`;
                return (
                  <li key={scope} class="dash-switch-row">
                    <span id={labelId} class="dash-switch-label">
                      {t(CONSENT_LABEL_KEYS[scope])}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-labelledby={labelId}
                      class={`dash-switch${enabled ? ' is-on' : ''}`}
                      onClick={() => {
                        void handleConsentToggle(scope);
                      }}
                    >
                      <span class="dash-switch-thumb" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <section id="event-saya" class="dash-card">
            <h2 class="dash-card-title">{t('dashboard.events.heading')}</h2>
            {rsvps.length === 0 ? (
              <p class="dash-muted">{t('dashboard.events.empty')}</p>
            ) : (
              <ul class="dash-event-list">
                {rsvps.map((item) => {
                  const ev = eventMap[item.eventId];
                  const eventDate = formatDate(
                    ev?.scheduledStartTime ?? item.updatedAt,
                    locale,
                    timezone,
                  );
                  return (
                    <li key={item.eventId} class="dash-event-row">
                      <div class="dash-event-info">
                        <span class="dash-event-name">{ev ? ev.name : item.eventId}</span>
                        {eventDate ? <span class="dash-muted">{eventDate}</span> : null}
                      </div>
                      <div class="dash-event-actions">
                        <span class="dash-status-tag">{t('dashboard.events.statusGoing')}</span>
                        <button
                          type="button"
                          class="dash-btn dash-btn--ghost"
                          onClick={() => {
                            void handleCancelRsvp(item.eventId);
                          }}
                        >
                          {t('dashboard.events.cancel')}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section id="data-saya" class="dash-card">
            <h2 class="dash-card-title">{t('dashboard.data.heading')}</h2>
            <p class="dash-muted">{t('dashboard.data.intro')}</p>
            <div class="dash-data-actions">
              <button
                type="button"
                class="dash-btn dash-btn--secondary"
                onClick={() => {
                  void handleExportData();
                }}
              >
                {t('dashboard.data.exportBtn')}
              </button>
              {!confirmDelete ? (
                <button
                  type="button"
                  class="dash-btn dash-btn--danger"
                  onClick={() => {
                    setConfirmDelete(true);
                    setDeleteState('idle');
                  }}
                >
                  {t('dashboard.data.deleteBtn')}
                </button>
              ) : null}
            </div>

            {exportError ? (
              <p class="dash-error-text" role="alert">
                {t('dashboard.data.exportError')}
              </p>
            ) : null}

            {confirmDelete ? (
              <div
                class="dash-confirm-box"
                role="region"
                aria-label={t('dashboard.data.deleteConfirmTitle')}
              >
                <p class="dash-confirm-title">{t('dashboard.data.deleteConfirmTitle')}</p>
                <p class="dash-muted">{t('dashboard.data.deleteConfirmBody')}</p>
                <div class="dash-data-actions">
                  <button
                    type="button"
                    class="dash-btn dash-btn--danger"
                    disabled={deleteState === 'working'}
                    onClick={() => {
                      void handleDeleteData();
                    }}
                  >
                    {t('dashboard.data.deleteConfirmBtn')}
                  </button>
                  <button
                    type="button"
                    class="dash-btn dash-btn--ghost"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {t('dashboard.data.deleteCancelBtn')}
                  </button>
                </div>
              </div>
            ) : null}

            {deleteState === 'fresh_login' ? (
              <div class="dash-confirm-box" role="alert">
                <p class="dash-text">{t('dashboard.data.deleteFreshLogin')}</p>
                <a href={loginHref} class="dash-btn dash-btn--primary">
                  {t('dashboard.loginCta')}
                </a>
              </div>
            ) : null}

            {deleteState === 'error' ? (
              <p class="dash-error-text" role="alert">
                {t('dashboard.data.deleteError')}
              </p>
            ) : null}
          </section>

          <section id="kartu-saya" class="dash-card">
            <h2 class="dash-card-title">{t('dashboard.card.heading')}</h2>
            <p class="dash-muted">{t('dashboard.card.intro')}</p>
            <div class="dash-card-builder">
              <div class="dash-card-canvas-wrap">
                <canvas
                  ref={cardCanvasRef}
                  class="dash-card-canvas"
                  width={MEMBER_CARD_WIDTH}
                  height={MEMBER_CARD_HEIGHT}
                  aria-label={t('dashboard.card.canvasLabel')}
                />
              </div>
              <div class="dash-card-controls">
                <label class="dash-field-label" htmlFor="dash-fav-game">
                  {t('dashboard.card.favouriteGameLabel')}
                </label>
                <input
                  id="dash-fav-game"
                  type="text"
                  class="dash-input"
                  maxLength={FAVOURITE_GAME_MAX_CHARS}
                  placeholder={t('dashboard.card.favouriteGamePlaceholder')}
                  value={favouriteGame}
                  onInput={(ev) => {
                    setFavouriteGame((ev.currentTarget as HTMLInputElement).value);
                    setCardStatus('idle');
                  }}
                />
                <div class="dash-data-actions">
                  <button
                    type="button"
                    class="dash-btn dash-btn--primary"
                    onClick={() => {
                      void handleDownloadCard();
                    }}
                  >
                    {t('dashboard.card.downloadBtn')}
                  </button>
                  <button
                    type="button"
                    class="dash-btn dash-btn--secondary"
                    onClick={() => {
                      void handleShareCard();
                    }}
                  >
                    {t('dashboard.card.shareBtn')}
                  </button>
                </div>
                {cardStatus === 'downloaded' ? (
                  <p class="dash-saved-pill" role="status">
                    {t('dashboard.card.downloaded')}
                  </p>
                ) : null}
                {cardStatus === 'shared' ? (
                  <p class="dash-saved-pill" role="status">
                    {t('dashboard.card.shared')}
                  </p>
                ) : null}
                {cardStatus === 'error' ? (
                  <p class="dash-error-text" role="alert">
                    {t('dashboard.card.error')}
                  </p>
                ) : null}
              </div>
            </div>
          </section>

          <BirthdaysCard locale={locale} csrfToken={me.csrfToken} />

          <WelcomeChecklist locale={locale} csrfToken={me.csrfToken} />

          <section id="laporan-saya" class="dash-card">
            <h2 class="dash-card-title">{t('dashboard.reports.heading')}</h2>
            {myReports.length === 0 ? (
              <p class="dash-muted">{t('dashboard.reports.empty')}</p>
            ) : (
              <ul class="dash-event-list">
                {myReports.map((item) => {
                  const reportDate = formatDate(item.updatedAt, locale, timezone);
                  return (
                    <li key={item.id} class="dash-report-row">
                      <div class="dash-report-head">
                        <span class="dash-role-tag">{t(REPORT_KIND_KEYS[item.kind])}</span>
                        <span class="dash-status-tag">{t(REPORT_STATUS_KEYS[item.status])}</span>
                        {reportDate ? <span class="dash-muted">{reportDate}</span> : null}
                      </div>
                      {item.publicNote ? (
                        <p class="dash-report-note">
                          <strong>{`${t('dashboard.reports.staffNote')}: `}</strong>
                          {item.publicNote}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <MyActivityCard locale={locale} userId={me.user.id} />
        </div>

        <div id="komunitas-dashboard" class="dash-section-block">
          <h2 class="dash-section-label">{t('dashboard.nav.groupCommunity')}</h2>
          <div class="dash-grid-2">
            <MabarBoard
              locale={locale}
              userId={me.user.id}
              role={me.user.role}
              csrfToken={me.csrfToken}
            />

            <IdeasBoard locale={locale} role={me.user.role} csrfToken={me.csrfToken} />

            <MotwCard
              locale={locale}
              userId={me.user.id}
              role={me.user.role}
              csrfToken={me.csrfToken}
            />

            <GiveawaysBoard locale={locale} role={me.user.role} csrfToken={me.csrfToken} />

            <ShowcaseBoard
              locale={locale}
              userId={me.user.id}
              role={me.user.role}
              csrfToken={me.csrfToken}
            />

            <PlaylistBoard
              locale={locale}
              userId={me.user.id}
              role={me.user.role}
              csrfToken={me.csrfToken}
            />
          </div>
        </div>

        {isStaff ? (
          <div class="dash-section-block">
            <StaffPanel locale={locale} role={me.user.role} csrfToken={me.csrfToken} />
          </div>
        ) : null}

        {isOwner ? (
          <div class="dash-section-block">
            <OwnerPanel locale={locale} csrfToken={me.csrfToken} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
