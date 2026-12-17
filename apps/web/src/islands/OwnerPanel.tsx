import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  BotRosterResponseSchema,
  OwnerFlagResponseSchema,
  OwnerHealthResponseSchema,
  OwnerLinksResponseSchema,
  OwnerPageViewsResponseSchema,
  type BotRosterItem,
  type LinkClickSourceTotal,
  type OwnerFlagKey,
  type OwnerHealthResponse,
  type OwnerPageViewsResponse,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';
import OwnerSiteContentEditor from './OwnerSiteContentEditor';

export interface OwnerPanelProps {
  locale: Locale;
  csrfToken: string;
}

/**
 * Owner Dashboard panel (T-041 / N3, TB-011 / BW-12, BW-13):
 * Health & daily quota overview, quick switches (`guest_chat_closed`, `read_only_mode`),
 * Server Bots roster, and Short-Link click totals. Rendered strictly for `owner`.
 */
export default function OwnerPanel({ locale, csrfToken }: OwnerPanelProps) {
  const t = createTranslator(locale);
  const [health, setHealth] = useState<OwnerHealthResponse | null>(null);
  const [bots, setBots] = useState<BotRosterItem[]>([]);
  const [links, setLinks] = useState<LinkClickSourceTotal[]>([]);
  const [pageViews, setPageViews] = useState<OwnerPageViewsResponse | null>(null);
  const [ownerError, setOwnerError] = useState(false);

  const loadOwnerData = useCallback(async (signal?: AbortSignal) => {
    try {
      const [healthRes, botsRes, linksRes, pageViewsRes] = await Promise.all([
        fetch('/api/owner/health', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/owner/bots', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/owner/links', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/owner/pageviews', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
      ]);
      if (healthRes.ok) {
        const parsed = OwnerHealthResponseSchema.safeParse(await healthRes.json());
        if (parsed.success) {
          setHealth(parsed.data);
        }
      }
      if (botsRes.ok) {
        const parsed = BotRosterResponseSchema.safeParse(await botsRes.json());
        if (parsed.success) {
          setBots(parsed.data.bots);
        }
      }
      if (linksRes.ok) {
        const parsed = OwnerLinksResponseSchema.safeParse(await linksRes.json());
        if (parsed.success) {
          setLinks(parsed.data.totals);
        }
      }
      if (pageViewsRes.ok) {
        const parsed = OwnerPageViewsResponseSchema.safeParse(await pageViewsRes.json());
        if (parsed.success) {
          setPageViews(parsed.data);
        }
      }
    } catch {
      // Ignore abort errors on unmount.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOwnerData(controller.signal);
    return () => controller.abort();
  }, [loadOwnerData]);

  const handleFlagToggle = async (key: OwnerFlagKey) => {
    if (!health) {
      return;
    }
    setOwnerError(false);
    const nextValue = !health.flags[key];
    try {
      const res = await fetch(`/api/owner/flags/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ value: nextValue }),
      });
      if (!res.ok) {
        setOwnerError(true);
        return;
      }
      const parsed = OwnerFlagResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setHealth((prev) =>
          prev ? { ...prev, flags: { ...prev.flags, [parsed.data.key]: parsed.data.value } } : prev,
        );
      }
    } catch {
      setOwnerError(true);
    }
  };

  return (
    <section id="owner-panel" class="dash-card" aria-label={t('owner.heading')}>
      <h2 class="dash-card-title">{t('owner.heading')}</h2>
      {ownerError ? (
        <p class="dash-error-text" role="alert">
          {t('owner.error')}
        </p>
      ) : null}

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('owner.health.heading')}</h3>
        <p class="dash-muted">{t('owner.health.quotaNote')}</p>
        {health ? (
          <ul class="dash-event-list">
            <li class="dash-event-row">
              <span class="dash-event-name">{t('owner.health.d1Label')}</span>
              <span class={health.d1 === 'ok' ? 'dash-status-tag' : 'dash-role-tag'}>
                {health.d1 === 'ok' ? t('owner.health.ok') : t('owner.health.error')}
              </span>
            </li>
            <li class="dash-event-row">
              <span class="dash-event-name">{t('owner.health.botLabel')}</span>
              <span class={health.discordBotConfigured ? 'dash-status-tag' : 'dash-role-tag'}>
                {health.discordBotConfigured ? t('owner.health.ok') : t('owner.health.missing')}
              </span>
            </li>
            <li class="dash-event-row">
              <span class="dash-event-name">{t('owner.health.webhookLabel')}</span>
              <span
                class={health.staffAlertWebhookConfigured ? 'dash-status-tag' : 'dash-role-tag'}
              >
                {health.staffAlertWebhookConfigured
                  ? t('owner.health.ok')
                  : t('owner.health.missing')}
              </span>
            </li>
          </ul>
        ) : null}
      </div>

      {health ? (
        <div class="dash-staff-block">
          <h3 class="dash-field-label">{t('owner.flags.heading')}</h3>
          <ul class="dash-switch-list">
            {(['guest_chat_closed', 'read_only_mode'] as const).map((flagKey) => {
              const enabled = health.flags[flagKey];
              const labelId = `owner-flag-label-${flagKey}`;
              const labelKey =
                flagKey === 'guest_chat_closed'
                  ? 'owner.flags.guest_chat_closed'
                  : 'owner.flags.read_only_mode';
              return (
                <li key={flagKey} class="dash-switch-row">
                  <span id={labelId} class="dash-switch-label">
                    {t(labelKey)}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-labelledby={labelId}
                    class={`dash-switch${enabled ? ' is-on' : ''}`}
                    onClick={() => void handleFlagToggle(flagKey)}
                  >
                    <span class="dash-switch-thumb" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <OwnerSiteContentEditor locale={locale} csrfToken={csrfToken} />

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('owner.bots.heading')}</h3>
        <ul class="dash-event-list">
          {bots.map((bot) => (
            <li key={bot.name} class="dash-event-row">
              <div class="dash-event-info">
                <span class="dash-event-name">{bot.name}</span>
                <span class="dash-muted">{bot.purpose ?? t('owner.bots.purposeEmpty')}</span>
              </div>
              {bot.link ? (
                <a
                  href={bot.link}
                  class="dash-btn dash-btn--ghost"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('owner.bots.openLink')}
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('owner.links.heading')}</h3>
        {links.length === 0 ? (
          <p class="dash-muted">{t('owner.links.empty')}</p>
        ) : (
          <ul class="dash-event-list">
            {links.map((item) => (
              <li key={item.source} class="dash-event-row">
                <span class="dash-event-name">{`/join/${item.source}`}</span>
                <span class="dash-status-tag">
                  {t('owner.links.clicks', { count: item.total })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('owner.pageviews.heading')}</h3>
        {pageViews && pageViews.paths.length > 0 ? (
          <>
            <p class="dash-muted">
              {t('owner.pageviews.summary', {
                count7d: pageViews.total7d,
                count30d: pageViews.total30d,
              })}
            </p>
            <ul class="dash-event-list">
              {pageViews.paths.map((item) => (
                <li key={item.path} class="dash-event-row">
                  <span class="dash-event-name">{item.path}</span>
                  <span class="dash-status-tag">
                    {t('owner.pageviews.pathCounts', {
                      count7d: item.views7d,
                      count30d: item.views30d,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p class="dash-muted">{t('owner.pageviews.empty')}</p>
        )}
      </div>
    </section>
  );
}
