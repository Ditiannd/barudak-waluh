import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  AuditLogResponseSchema,
  type AuditLogEntry,
  type AuditLogPagination,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

const AUDIT_PAGE_SIZE = 10;

export interface AuditLogViewerProps {
  locale: Locale;
}

function formatAuditTimestamp(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatAuditDetails(details: Record<string, unknown> | null): string {
  if (!details) {
    return '';
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined || value === null) {
      continue;
    }
    const rendered =
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value);
    parts.push(`${key}: ${rendered}`);
  }
  return parts.join(' · ');
}

function buildAuditQueryUrl(params: {
  page: number;
  action: string;
  actorId: string;
  targetId: string;
}): string {
  const search = new URLSearchParams();
  search.set('page', String(params.page));
  search.set('limit', String(AUDIT_PAGE_SIZE));
  if (params.action) {
    search.set('action', params.action);
  }
  if (params.actorId) {
    search.set('actorId', params.actorId);
  }
  if (params.targetId) {
    search.set('targetId', params.targetId);
  }
  return `/api/mod/audit?${search.toString()}`;
}

/**
 * Read-only, paginated, filterable Audit Log viewer (`T-052` / `H4`).
 * Rendered inside `StaffPanel` for server-verified `staff` and `owner` users only.
 */
export default function AuditLogViewer({ locale }: AuditLogViewerProps) {
  const t = createTranslator(locale);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [availableActions, setAvailableActions] = useState<string[]>([]);
  const [pagination, setPagination] = useState<AuditLogPagination>({
    page: 1,
    limit: AUDIT_PAGE_SIZE,
    total: 0,
    totalPages: 0,
    hasPrev: false,
    hasNext: false,
  });
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);

  const [actionFilter, setActionFilter] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [appliedActor, setAppliedActor] = useState('');
  const [appliedTarget, setAppliedTarget] = useState('');
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);

  const loadAuditLog = useCallback(
    async (
      query: { page: number; action: string; actorId: string; targetId: string },
      signal?: AbortSignal,
    ) => {
      setLoading(true);
      setHasError(false);
      try {
        const res = await fetch(buildAuditQueryUrl(query), {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        });
        if (!res.ok) {
          setHasError(true);
          setLoading(false);
          return;
        }
        const parsed = AuditLogResponseSchema.safeParse(await res.json());
        if (!parsed.success) {
          setHasError(true);
          setLoading(false);
          return;
        }
        setEntries(parsed.data.entries);
        setPagination(parsed.data.pagination);
        setAvailableActions(parsed.data.availableActions);
        setLoading(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setHasError(true);
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAuditLog(
      { page, action: actionFilter, actorId: appliedActor, targetId: appliedTarget },
      controller.signal,
    );
    return () => controller.abort();
  }, [loadAuditLog, page, actionFilter, appliedActor, appliedTarget, reloadNonce]);

  const handleActionChange = (nextAction: string) => {
    setActionFilter(nextAction);
    setPage(1);
  };

  const handleApplyFilters = (ev: Event) => {
    ev.preventDefault();
    setAppliedActor(actorInput.trim());
    setAppliedTarget(targetInput.trim());
    setPage(1);
  };

  const handleResetFilters = () => {
    setActionFilter('');
    setActorInput('');
    setTargetInput('');
    setAppliedActor('');
    setAppliedTarget('');
    setPage(1);
  };

  const actionOptions =
    actionFilter && !availableActions.includes(actionFilter)
      ? [actionFilter, ...availableActions]
      : availableActions;

  return (
    <div id="staff-audit-log" class="dash-staff-block" aria-labelledby="staff-audit-heading">
      <div class="dash-stack">
        <h3 id="staff-audit-heading" class="dash-field-label">
          {t('staff.audit.heading')}
        </h3>
        <p class="dash-muted">{t('staff.audit.intro')}</p>
      </div>

      <form class="dash-audit-filters" onSubmit={handleApplyFilters}>
        <div class="dash-field">
          <label class="dash-field-label" htmlFor="staff-audit-action">
            {t('staff.audit.actionLabel')}
          </label>
          <select
            id="staff-audit-action"
            class="dash-input"
            value={actionFilter}
            onChange={(ev) => handleActionChange((ev.currentTarget as HTMLSelectElement).value)}
          >
            <option value="">{t('staff.audit.actionAll')}</option>
            {actionOptions.map((actionName) => (
              <option key={actionName} value={actionName}>
                {actionName}
              </option>
            ))}
          </select>
        </div>

        <div class="dash-field">
          <label class="dash-field-label" htmlFor="staff-audit-actor">
            {t('staff.audit.actorFilterLabel')}
          </label>
          <input
            id="staff-audit-actor"
            type="text"
            class="dash-input"
            placeholder={t('staff.audit.actorFilterPlaceholder')}
            value={actorInput}
            onInput={(ev) => setActorInput((ev.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <div class="dash-field">
          <label class="dash-field-label" htmlFor="staff-audit-target">
            {t('staff.audit.targetFilterLabel')}
          </label>
          <input
            id="staff-audit-target"
            type="text"
            class="dash-input"
            placeholder={t('staff.audit.targetFilterPlaceholder')}
            value={targetInput}
            onInput={(ev) => setTargetInput((ev.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <div class="dash-data-actions">
          <button type="submit" class="dash-btn dash-btn--secondary">
            {t('staff.audit.applyBtn')}
          </button>
          <button
            type="button"
            class="dash-btn dash-btn--ghost"
            onClick={handleResetFilters}
            disabled={
              !actionFilter && !actorInput && !targetInput && !appliedActor && !appliedTarget
            }
          >
            {t('staff.audit.resetBtn')}
          </button>
        </div>
      </form>

      {loading ? (
        <div class="dash-audit-skeleton" role="status" aria-busy="true">
          <span class="sr-only">{t('staff.audit.loading')}</span>
          <div class="dash-audit-skeleton-row" aria-hidden="true" />
          <div class="dash-audit-skeleton-row" aria-hidden="true" />
          <div class="dash-audit-skeleton-row" aria-hidden="true" />
        </div>
      ) : hasError ? (
        <div class="dash-audit-state" role="alert">
          <p class="dash-error-text">{t('staff.audit.error')}</p>
          <button
            type="button"
            class="dash-btn dash-btn--secondary"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            {t('staff.audit.retry')}
          </button>
        </div>
      ) : entries.length === 0 ? (
        <p class="dash-muted">{t('staff.audit.empty')}</p>
      ) : (
        <ul class="dash-event-list" aria-label={t('staff.audit.listLabel')}>
          {entries.map((entry) => {
            const detailSummary = formatAuditDetails(entry.details);
            return (
              <li key={entry.id} class="dash-report-row">
                <div class="dash-report-head">
                  <span class="dash-role-tag">{entry.action}</span>
                  <time class="dash-audit-time" dateTime={entry.createdAt}>
                    {formatAuditTimestamp(entry.createdAt, locale)}
                  </time>
                </div>
                <dl class="dash-audit-meta">
                  <div class="dash-audit-meta-row">
                    <dt class="dash-audit-term">{t('staff.audit.actorLabel')}</dt>
                    <dd class="dash-audit-val">{entry.actorId}</dd>
                  </div>
                  {entry.target ? (
                    <div class="dash-audit-meta-row">
                      <dt class="dash-audit-term">{t('staff.audit.targetLabel')}</dt>
                      <dd class="dash-audit-val">{entry.target}</dd>
                    </div>
                  ) : null}
                  {detailSummary ? (
                    <div class="dash-audit-meta-row">
                      <dt class="dash-audit-term">{t('staff.audit.detailsLabel')}</dt>
                      <dd class="dash-audit-val">{detailSummary}</dd>
                    </div>
                  ) : null}
                </dl>
              </li>
            );
          })}
        </ul>
      )}

      {!hasError && pagination.total > 0 ? (
        <nav class="dash-audit-pagination" aria-label={t('staff.audit.paginationLabel')}>
          <button
            type="button"
            class="dash-btn dash-btn--secondary"
            disabled={!pagination.hasPrev || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            {t('staff.audit.prevBtn')}
          </button>
          <span class="dash-muted" aria-live="polite">
            {t('staff.audit.pageStatus', {
              page: String(pagination.page),
              totalPages: String(Math.max(1, pagination.totalPages)),
              total: String(pagination.total),
            })}
          </span>
          <button
            type="button"
            class="dash-btn dash-btn--secondary"
            disabled={!pagination.hasNext || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            {t('staff.audit.nextBtn')}
          </button>
        </nav>
      ) : null}
    </div>
  );
}
