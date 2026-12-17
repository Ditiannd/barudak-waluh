import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  GuestChatToggleResponseSchema,
  RaidLockdownResponseSchema,
  RaidStateResponseSchema,
  ShowcaseListResponseSchema,
  StaffGuestChatStateResponseSchema,
  StaffQueueListResponseSchema,
  StaffQuoteMutationResponseSchema,
  StaffQuotesListResponseSchema,
  type AuthRole,
  type GuestMuteDuration,
  type ModerationAction,
  type QueueKind,
  type QueueStatus,
  type RaidStateResponse,
  type ShowcaseItem,
  type StaffGuestMessageItem,
  type StaffQueueItem,
  type StaffQuoteItem,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface StaffPanelProps {
  locale: Locale;
  role: AuthRole;
  csrfToken: string;
}

const KIND_KEYS: Record<QueueKind, MessageKey> = {
  report: 'dashboard.reports.kind.report',
  appeal: 'dashboard.reports.kind.appeal',
  ticket: 'dashboard.reports.kind.ticket',
};

const STATUS_KEYS: Record<QueueStatus, MessageKey> = {
  new: 'dashboard.reports.status.new',
  working: 'dashboard.reports.status.working',
  done: 'dashboard.reports.status.done',
};

/**
 * Staff Dashboard panel (TB-010 / BW-11):
 * Queue triage, guest chat moderation (close switch, delete message, mute session),
 * and audited moderation actions. Rendered only for server-verified `staff` or `owner`.
 */
export default function StaffPanel({ locale, role, csrfToken }: StaffPanelProps) {
  const t = createTranslator(locale);
  const [queueItems, setQueueItems] = useState<StaffQueueItem[]>([]);
  const [guestClosed, setGuestClosed] = useState(false);
  const [guestMessages, setGuestMessages] = useState<StaffGuestMessageItem[]>([]);
  const [raidState, setRaidState] = useState<RaidStateResponse | null>(null);
  const [raidReason, setRaidReason] = useState('');
  const [pendingShowcase, setPendingShowcase] = useState<ShowcaseItem[]>([]);
  const [staffQuotes, setStaffQuotes] = useState<StaffQuoteItem[]>([]);
  const [staffError, setStaffError] = useState(false);

  const [targetUserId, setTargetUserId] = useState('');
  const [modAction, setModAction] = useState<ModerationAction>('timeout');
  const [modReason, setModReason] = useState('');
  const [modSuccess, setModSuccess] = useState(false);

  const loadStaffData = useCallback(async (signal?: AbortSignal) => {
    try {
      const [queueRes, guestRes, raidRes, showcaseRes, quotesRes] = await Promise.all([
        fetch('/api/staff/queue', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/staff/guest-chat', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/staff/raid', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/staff/showcase', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
        fetch('/api/staff/quotes', {
          headers: { Accept: 'application/json' },
          signal: signal ?? null,
        }),
      ]);
      if (queueRes.ok) {
        const parsed = StaffQueueListResponseSchema.safeParse(await queueRes.json());
        if (parsed.success) {
          setQueueItems(parsed.data.items);
        }
      }
      if (guestRes.ok) {
        const parsed = StaffGuestChatStateResponseSchema.safeParse(await guestRes.json());
        if (parsed.success) {
          setGuestClosed(parsed.data.closed);
          setGuestMessages(parsed.data.messages);
        }
      }
      if (raidRes.ok) {
        const parsed = RaidStateResponseSchema.safeParse(await raidRes.json());
        if (parsed.success) {
          setRaidState(parsed.data);
          setGuestClosed(parsed.data.guestChatClosed);
        }
      }
      if (showcaseRes.ok) {
        const parsed = ShowcaseListResponseSchema.safeParse(await showcaseRes.json());
        if (parsed.success) {
          setPendingShowcase(parsed.data.items);
        }
      }
      if (quotesRes.ok) {
        const parsed = StaffQuotesListResponseSchema.safeParse(await quotesRes.json());
        if (parsed.success) {
          setStaffQuotes(parsed.data.quotes);
        }
      }
    } catch {
      // Ignore abort / network errors on initial load.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadStaffData(controller.signal);
    return () => controller.abort();
  }, [loadStaffData]);

  const handleToggleQuoteHidden = async (quote: StaffQuoteItem) => {
    setStaffError(false);
    try {
      const res = await fetch(`/api/staff/quotes/${encodeURIComponent(quote.messageId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ hidden: !quote.hidden }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      const parsed = StaffQuoteMutationResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setStaffQuotes((prev) =>
          prev.map((q) => (q.messageId === quote.messageId ? parsed.data.quote : q)),
        );
      }
    } catch {
      setStaffError(true);
    }
  };

  const handleReviewShowcase = async (id: number, status: 'approved' | 'rejected') => {
    setStaffError(false);
    try {
      const res = await fetch(`/api/staff/showcase/${id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      setPendingShowcase((prev) => prev.filter((item) => item.id !== id));
    } catch {
      setStaffError(true);
    }
  };

  const handleAdvanceQueue = async (item: StaffQueueItem, nextStatus: QueueStatus) => {
    setStaffError(false);
    try {
      const res = await fetch(`/api/staff/queue/${item.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      setQueueItems((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, status: nextStatus } : q)),
      );
    } catch {
      setStaffError(true);
    }
  };

  const handleToggleGuestChat = async () => {
    setStaffError(false);
    try {
      const res = await fetch('/api/staff/guest-chat', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ closed: !guestClosed }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      const parsed = GuestChatToggleResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setGuestClosed(parsed.data.closed);
      }
    } catch {
      setStaffError(true);
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    setStaffError(false);
    try {
      const res = await fetch(`/api/staff/messages/${encodeURIComponent(messageId)}/delete`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      setGuestMessages((prev) => prev.filter((m) => m.messageId !== messageId));
    } catch {
      setStaffError(true);
    }
  };

  const handleMuteSession = async (sessionHash: string, duration: GuestMuteDuration) => {
    setStaffError(false);
    try {
      const res = await fetch(`/api/staff/guests/${encodeURIComponent(sessionHash)}/mute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ duration }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      setGuestMessages((prev) =>
        prev.map((m) => (m.sessionHash === sessionHash ? { ...m, muted: true } : m)),
      );
    } catch {
      setStaffError(true);
    }
  };

  const handleRaidLockdown = async (action: 'close_guest_chat' | 'reopen_guest_chat') => {
    setStaffError(false);
    const reason = raidReason.trim();
    if (reason.length < 5) {
      setStaffError(true);
      return;
    }
    try {
      const res = await fetch('/api/staff/raid/lockdown', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ action, reason }),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      const parsed = RaidLockdownResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setGuestClosed(parsed.data.guestChatClosed);
        setRaidReason('');
        void loadStaffData();
      }
    } catch {
      setStaffError(true);
    }
  };

  const handleSubmitModAction = async (ev: Event) => {
    ev.preventDefault();
    setStaffError(false);
    setModSuccess(false);
    try {
      const body: Record<string, unknown> = {
        targetUserId: targetUserId.trim(),
        action: modAction,
        reason: modReason.trim(),
      };
      if (modAction === 'timeout') {
        body.durationSeconds = 600;
      }
      const res = await fetch('/api/staff/mod-actions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setStaffError(true);
        return;
      }
      setModSuccess(true);
      setTargetUserId('');
      setModReason('');
    } catch {
      setStaffError(true);
    }
  };

  return (
    <section id="staff-panel" class="dash-card" aria-label={t('staff.heading')}>
      <h2 class="dash-card-title">{t('staff.heading')}</h2>
      {staffError ? (
        <p class="dash-error-text" role="alert">
          {t('staff.error')}
        </p>
      ) : null}

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('staff.queue.heading')}</h3>
        {queueItems.length === 0 ? (
          <p class="dash-muted">{t('staff.queue.empty')}</p>
        ) : (
          <ul class="dash-event-list">
            {queueItems.map((item) => (
              <li key={item.id} class="dash-report-row">
                <div class="dash-report-head">
                  <span class="dash-role-tag">{t(KIND_KEYS[item.kind])}</span>
                  <span class="dash-status-tag">{t(STATUS_KEYS[item.status])}</span>
                </div>
                <p class="dash-report-note">{item.body}</p>
                {item.status !== 'done' ? (
                  <div class="dash-data-actions">
                    {item.status === 'new' ? (
                      <button
                        type="button"
                        class="dash-btn dash-btn--secondary"
                        onClick={() => void handleAdvanceQueue(item, 'working')}
                      >
                        {t('staff.queue.advanceWorking')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      class="dash-btn dash-btn--primary"
                      onClick={() => void handleAdvanceQueue(item, 'done')}
                    >
                      {t('staff.queue.advanceDone')}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="dash-staff-block">
        <div class="dash-report-head">
          <h3 class="dash-field-label">{t('staff.guest.heading')}</h3>
          <span class={guestClosed ? 'dash-role-tag' : 'dash-status-tag'}>
            {guestClosed ? t('staff.guest.closedBadge') : t('staff.guest.openBadge')}
          </span>
          <button
            type="button"
            class="dash-btn dash-btn--secondary"
            onClick={() => void handleToggleGuestChat()}
          >
            {guestClosed ? t('staff.guest.openBtn') : t('staff.guest.closeBtn')}
          </button>
        </div>

        {guestMessages.length === 0 ? (
          <p class="dash-muted">{t('staff.guest.empty')}</p>
        ) : (
          <ul class="dash-event-list">
            {guestMessages.map((msg) => (
              <li key={msg.messageId} class="dash-event-row">
                <div class="dash-event-info">
                  <span class="dash-event-name">{msg.nickname}</span>
                  {msg.muted ? (
                    <span class="dash-role-tag">{t('staff.guest.mutedBadge')}</span>
                  ) : null}
                </div>
                <div class="dash-data-actions">
                  <button
                    type="button"
                    class="dash-btn dash-btn--danger"
                    onClick={() => void handleDeleteMessage(msg.messageId)}
                  >
                    {t('staff.guest.deleteBtn')}
                  </button>
                  <button
                    type="button"
                    class="dash-btn dash-btn--ghost"
                    onClick={() => void handleMuteSession(msg.sessionHash, '1h')}
                  >
                    {t('staff.guest.mute1h')}
                  </button>
                  <button
                    type="button"
                    class="dash-btn dash-btn--ghost"
                    onClick={() => void handleMuteSession(msg.sessionHash, '24h')}
                  >
                    {t('staff.guest.mute24h')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="dash-staff-block">
        <div class="dash-report-head">
          <h3 class="dash-field-label">{t('staff.raid.heading')}</h3>
          <span class={raidState?.status === 'alert' ? 'dash-role-tag' : 'dash-status-tag'}>
            {raidState?.status === 'alert'
              ? t('staff.raid.statusAlert')
              : raidState?.status === 'normal'
                ? t('staff.raid.statusNormal')
                : t('staff.raid.statusUnavailable')}
          </span>
        </div>
        {raidState ? (
          <p class="dash-muted">
            {t('staff.raid.metrics', {
              joins: String(raidState.recentJoins),
              young: String(raidState.youngAccounts),
              minutes: String(raidState.windowMinutes),
            })}
          </p>
        ) : null}
        {raidState?.lastAction ? (
          <p class="dash-muted">
            {t('staff.raid.lastAction', {
              prev: raidState.lastAction.previousValue,
              next: raidState.lastAction.newValue,
            })}
          </p>
        ) : null}
        <label class="dash-field-label" htmlFor="staff-raid-reason">
          {t('staff.raid.reasonLabel')}
        </label>
        <input
          id="staff-raid-reason"
          type="text"
          class="dash-input"
          placeholder={t('staff.raid.reasonPlaceholder')}
          value={raidReason}
          onInput={(ev) => setRaidReason((ev.currentTarget as HTMLInputElement).value)}
        />
        <div class="dash-data-actions">
          <button
            type="button"
            class={guestClosed ? 'dash-btn dash-btn--secondary' : 'dash-btn dash-btn--danger'}
            onClick={() =>
              void handleRaidLockdown(guestClosed ? 'reopen_guest_chat' : 'close_guest_chat')
            }
          >
            {guestClosed ? t('staff.raid.undoBtn') : t('staff.raid.lockdownBtn')}
          </button>
        </div>
        {!raidState?.verificationLevelChangeEnabled ? (
          <p class="dash-muted">{t('staff.raid.manualSteps')}</p>
        ) : null}
      </div>

      {pendingShowcase.length > 0 ? (
        <div class="dash-staff-block">
          <h3 class="dash-field-label">{t('staff.showcase.heading')}</h3>
          <ul class="dash-list">
            {pendingShowcase.map((item) => (
              <li key={item.id} class="dash-list-row">
                <div class="dash-stack">
                  <span class="dash-text">{item.caption || item.clipUrl || `#${item.id}`}</span>
                  <div class="dash-data-actions">
                    <button
                      type="button"
                      class="dash-btn dash-btn--primary"
                      onClick={() => void handleReviewShowcase(item.id, 'approved')}
                    >
                      {t('staff.showcase.approveBtn')}
                    </button>
                    <button
                      type="button"
                      class="dash-btn dash-btn--danger"
                      onClick={() => void handleReviewShowcase(item.id, 'rejected')}
                    >
                      {t('staff.showcase.rejectBtn')}
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div class="dash-staff-block">
        <h3 class="dash-field-label">{t('staff.quotes.heading')}</h3>
        {staffQuotes.length === 0 ? (
          <p class="dash-muted">{t('staff.quotes.empty')}</p>
        ) : (
          <ul class="dash-event-list">
            {staffQuotes.map((quote) => (
              <li key={quote.messageId} class="dash-report-row">
                <div class="dash-report-head">
                  <span class="dash-event-name">{quote.authorName}</span>
                  <span class={quote.hidden ? 'dash-role-tag' : 'dash-status-tag'}>
                    {quote.hidden ? t('staff.quotes.hiddenBadge') : t('staff.quotes.visibleBadge')}
                  </span>
                </div>
                <p class="dash-report-note">{quote.content}</p>
                <div class="dash-data-actions">
                  <button
                    type="button"
                    class={
                      quote.hidden ? 'dash-btn dash-btn--secondary' : 'dash-btn dash-btn--danger'
                    }
                    onClick={() => void handleToggleQuoteHidden(quote)}
                  >
                    {quote.hidden ? t('staff.quotes.unhideBtn') : t('staff.quotes.hideBtn')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form class="dash-staff-block" onSubmit={(ev) => void handleSubmitModAction(ev)}>
        <h3 class="dash-field-label">{t('staff.mod.heading')}</h3>
        <label class="dash-field-label" htmlFor="staff-mod-target">
          {t('staff.mod.targetLabel')}
        </label>
        <input
          id="staff-mod-target"
          type="text"
          class="dash-input"
          value={targetUserId}
          onInput={(ev) => setTargetUserId((ev.currentTarget as HTMLInputElement).value)}
          required
        />
        <label class="dash-field-label" htmlFor="staff-mod-action">
          {t('staff.mod.actionLabel')}
        </label>
        <select
          id="staff-mod-action"
          class="dash-input"
          value={modAction}
          onChange={(ev) =>
            setModAction((ev.currentTarget as HTMLSelectElement).value as ModerationAction)
          }
        >
          <option value="timeout">{t('staff.mod.actionTimeout')}</option>
          <option value="kick">{t('staff.mod.actionKick')}</option>
          {role === 'owner' ? <option value="ban">{t('staff.mod.actionBan')}</option> : null}
        </select>
        <label class="dash-field-label" htmlFor="staff-mod-reason">
          {t('staff.mod.reasonLabel')}
        </label>
        <input
          id="staff-mod-reason"
          type="text"
          class="dash-input"
          placeholder={t('staff.mod.reasonPlaceholder')}
          value={modReason}
          onInput={(ev) => setModReason((ev.currentTarget as HTMLInputElement).value)}
          required
        />
        <div class="dash-data-actions">
          <button type="submit" class="dash-btn dash-btn--primary">
            {t('staff.mod.submitBtn')}
          </button>
          {modSuccess ? (
            <span class="dash-saved-pill" role="status">
              {t('staff.mod.success')}
            </span>
          ) : null}
        </div>
      </form>
    </section>
  );
}
