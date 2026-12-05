import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  OwnerSiteContentResponseSchema,
  PutSiteContentResponseSchema,
  SITE_CONTENT_KEYS,
  SITE_CONTENT_MAX_CHARS,
  sanitizeSiteContentText,
  type SiteContentHistoryItem,
  type SiteContentItem,
  type SiteContentKey,
  type SiteContentLocale,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface OwnerSiteContentEditorProps {
  locale: Locale;
  csrfToken: string;
}

function getCatalogDefault(targetLocale: Locale, key: SiteContentKey): string {
  if (key.startsWith('team.bio.')) {
    return createTranslator(targetLocale)('owner.content.teamBioDefault');
  }
  const targetTranslator = createTranslator(targetLocale);
  return targetTranslator(key as MessageKey);
}

function findActiveOverride(
  entries: readonly SiteContentItem[],
  key: SiteContentKey,
  targetLocale: SiteContentLocale,
): string {
  return entries.find((item) => item.key === key && item.locale === targetLocale)?.value ?? '';
}

/**
 * Owner Website Text Editor (`TB-012` / `BW-14` / `N1`):
 * Edits allow-listed homepage headline, cards, FAQ, and team bios per locale with a live
 * plain-text display and recent revision history with one-click restore.
 */
export default function OwnerSiteContentEditor({ locale, csrfToken }: OwnerSiteContentEditorProps) {
  const t = createTranslator(locale);
  const [entries, setEntries] = useState<SiteContentItem[]>([]);
  const [history, setHistory] = useState<SiteContentHistoryItem[]>([]);
  const [selectedKey, setSelectedKey] = useState<SiteContentKey>('hero.pitch');
  const [selectedLocale, setSelectedLocale] = useState<SiteContentLocale>(locale);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusKind, setStatusKind] = useState<'idle' | 'saved' | 'reset' | 'error'>('idle');

  const loadContent = useCallback(
    async (
      nextKey: SiteContentKey,
      nextLocale: SiteContentLocale,
      signal?: AbortSignal,
    ): Promise<void> => {
      try {
        const res = await fetch('/api/owner/content', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        });
        if (!res.ok) {
          return;
        }
        const parsed = OwnerSiteContentResponseSchema.safeParse(await res.json());
        if (parsed.success) {
          setEntries(parsed.data.entries);
          setHistory(parsed.data.history);
          setDraft(findActiveOverride(parsed.data.entries, nextKey, nextLocale));
        }
      } catch {
        // Ignore abort errors on unmount.
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadContent('hero.pitch', locale, controller.signal);
    return () => controller.abort();
  }, [loadContent, locale]);

  const handleSelectKey = (nextKey: SiteContentKey) => {
    setSelectedKey(nextKey);
    setStatusKind('idle');
    setDraft(findActiveOverride(entries, nextKey, selectedLocale));
  };

  const handleSelectLocale = (nextLocale: SiteContentLocale) => {
    setSelectedLocale(nextLocale);
    setStatusKind('idle');
    setDraft(findActiveOverride(entries, selectedKey, nextLocale));
  };

  const submitContentUpdate = async (
    targetKey: SiteContentKey,
    targetLocale: SiteContentLocale,
    rawValue: string,
  ) => {
    setSaving(true);
    setStatusKind('idle');
    try {
      const res = await fetch(`/api/owner/content/${encodeURIComponent(targetKey)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ locale: targetLocale, value: rawValue }),
      });
      if (!res.ok) {
        setStatusKind('error');
        return;
      }
      const parsed = PutSiteContentResponseSchema.safeParse(await res.json());
      if (!parsed.success) {
        setStatusKind('error');
        return;
      }
      setStatusKind(parsed.data.reset ? 'reset' : 'saved');
      await loadContent(targetKey, targetLocale);
    } catch {
      setStatusKind('error');
    } finally {
      setSaving(false);
    }
  };

  const sanitizedDraft = sanitizeSiteContentText(draft, SITE_CONTENT_MAX_CHARS);
  const catalogDefault = getCatalogDefault(selectedLocale, selectedKey);
  const liveViewText =
    sanitizedDraft !== null && sanitizedDraft.length > 0 ? sanitizedDraft : catalogDefault;
  const activeOverride = findActiveOverride(entries, selectedKey, selectedLocale);

  return (
    <div id="owner-site-content" class="dash-staff-block">
      <h3 class="dash-field-label">{t('owner.content.heading')}</h3>
      <p class="dash-muted">{t('owner.content.intro')}</p>

      <div class="dash-content-controls">
        <div>
          <label class="dash-field-label" for="owner-content-key">
            {t('owner.content.keyLabel')}
          </label>
          <select
            id="owner-content-key"
            class="dash-input"
            value={selectedKey}
            onChange={(e) => handleSelectKey(e.currentTarget.value as SiteContentKey)}
          >
            {SITE_CONTENT_KEYS.map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label class="dash-field-label" for="owner-content-locale">
            {t('owner.content.localeLabel')}
          </label>
          <select
            id="owner-content-locale"
            class="dash-input"
            value={selectedLocale}
            onChange={(e) => handleSelectLocale(e.currentTarget.value as SiteContentLocale)}
          >
            <option value="id">{t('owner.content.localeId')}</option>
            <option value="en">{t('owner.content.localeEn')}</option>
          </select>
        </div>
      </div>

      <div>
        <label class="dash-field-label" for="owner-content-value">
          {t('owner.content.valueLabel')}
        </label>
        <textarea
          id="owner-content-value"
          class="dash-input"
          rows={3}
          maxLength={SITE_CONTENT_MAX_CHARS}
          placeholder={catalogDefault}
          value={draft}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            if (statusKind !== 'idle') {
              setStatusKind('idle');
            }
          }}
        />
      </div>

      <div class="dash-live-view-box" aria-live="polite">
        <span class="dash-field-label">{t('owner.content.liveViewLabel')}</span>
        <p class="dash-text">{liveViewText}</p>
      </div>

      <div class="dash-event-actions">
        <button
          type="button"
          class="dash-btn dash-btn--primary"
          disabled={saving || sanitizedDraft === null}
          onClick={() => void submitContentUpdate(selectedKey, selectedLocale, draft)}
        >
          {t('owner.content.saveBtn')}
        </button>
        <button
          type="button"
          class="dash-btn dash-btn--secondary"
          disabled={saving || (activeOverride.length === 0 && draft.trim().length === 0)}
          onClick={() => void submitContentUpdate(selectedKey, selectedLocale, '')}
        >
          {t('owner.content.resetBtn')}
        </button>
        {statusKind === 'saved' ? (
          <span class="dash-saved-pill" role="status">
            {t('owner.content.saved')}
          </span>
        ) : null}
        {statusKind === 'reset' ? (
          <span class="dash-saved-pill" role="status">
            {t('owner.content.resetDone')}
          </span>
        ) : null}
        {statusKind === 'error' ? (
          <span class="dash-error-pill" role="alert">
            {t('owner.content.error')}
          </span>
        ) : null}
      </div>

      <h4 class="dash-field-label">{t('owner.content.historyHeading')}</h4>
      {history.length === 0 ? (
        <p class="dash-muted">{t('owner.content.historyEmpty')}</p>
      ) : (
        <ul class="dash-event-list">
          {history.slice(0, 5).map((item) => (
            <li key={item.id} class="dash-event-row">
              <div class="dash-event-info">
                <span class="dash-event-name">{`${item.key} (${item.locale})`}</span>
                <span class="dash-muted">
                  {item.value.length > 0 ? item.value : t('owner.content.historyResetTag')}
                </span>
              </div>
              {item.previousValue !== null ? (
                <button
                  type="button"
                  class="dash-btn dash-btn--ghost"
                  disabled={saving}
                  onClick={() => {
                    setSelectedKey(item.key);
                    setSelectedLocale(item.locale);
                    setDraft(item.previousValue ?? '');
                    void submitContentUpdate(item.key, item.locale, item.previousValue ?? '');
                  }}
                >
                  {t('owner.content.restoreBtn')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
