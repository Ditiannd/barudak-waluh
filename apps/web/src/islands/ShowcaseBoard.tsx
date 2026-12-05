import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  SHOWCASE_CAPTION_MAX_CHARS,
  ShowcaseListResponseSchema,
  type AuthRole,
  type ShowcaseItem,
  type ShowcaseKind,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface ShowcaseBoardProps {
  locale: Locale;
  userId: string;
  role: AuthRole;
  csrfToken: string;
}

/**
 * Showcase board (TB-027 / BW-31):
 * Members upload PNG/JPEG/WebP screenshots (<= 5 MB, re-encoded to <= 1600 px in R2)
 * or paste YouTube/Twitch clip links. Items stay pending until staff approval; authors
 * can delete their own items, and members can report items back to the staff queue.
 */
export default function ShowcaseBoard({ locale, userId, role, csrfToken }: ShowcaseBoardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [items, setItems] = useState<ShowcaseItem[]>([]);
  const [kind, setKind] = useState<ShowcaseKind>('clip');
  const [clipUrl, setClipUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [submittedFlash, setSubmittedFlash] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadItems = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/showcase', {
        headers: { Accept: 'application/json' },
        signal: signal ?? null,
      });
      if (!res.ok) {
        return;
      }
      const parsed = ShowcaseListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setEnabled(true);
        setItems(parsed.data.items);
      }
    } catch {
      // Ignore abort / disabled module.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadItems(controller.signal);
    return () => controller.abort();
  }, [loadItems]);

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    setError(false);
    setSubmittedFlash(false);
    setBusy(true);
    try {
      let res: Response;
      if (kind === 'image') {
        const file = fileRef.current?.files?.[0];
        if (!file) {
          setError(true);
          return;
        }
        const formData = new FormData();
        formData.append('file', file);
        formData.append('caption', caption.trim());
        res = await fetch('/api/showcase', {
          method: 'POST',
          headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
          body: formData,
        });
      } else {
        res = await fetch('/api/showcase', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({ kind: 'clip', url: clipUrl.trim(), caption: caption.trim() }),
        });
      }
      if (!res.ok) {
        setError(true);
        return;
      }
      setClipUrl('');
      setCaption('');
      if (fileRef.current) {
        fileRef.current.value = '';
      }
      setSubmittedFlash(true);
      await loadItems();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/showcase/${id}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      await loadItems();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleReport = async (id: number) => {
    setError(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/showcase/${id}/report`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      await loadItems();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return null;
  }

  const isStaff = role === 'staff' || role === 'owner';

  return (
    <section id="showcase" class="dash-card">
      <div class="dash-card-header">
        <h2 class="dash-card-title">{t('showcase.heading')}</h2>
      </div>
      <p class="dash-muted">{t('showcase.intro')}</p>

      <form
        class="dash-form"
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <div class="dash-field">
          <label class="dash-label" htmlFor="showcase-kind">
            {t('showcase.form.kindLabel')}
          </label>
          <select
            id="showcase-kind"
            class="dash-input"
            value={kind}
            onChange={(e) => setKind((e.currentTarget as HTMLSelectElement).value as ShowcaseKind)}
          >
            <option value="clip">{t('showcase.kind.clip')}</option>
            <option value="image">{t('showcase.kind.image')}</option>
          </select>
        </div>

        {kind === 'clip' ? (
          <div class="dash-field">
            <label class="dash-label" htmlFor="showcase-clip-url">
              {t('showcase.form.urlLabel')}
            </label>
            <input
              id="showcase-clip-url"
              type="url"
              class="dash-input"
              value={clipUrl}
              onInput={(e) => setClipUrl((e.currentTarget as HTMLInputElement).value)}
              required
            />
          </div>
        ) : (
          <div class="dash-field">
            <label class="dash-label" htmlFor="showcase-file">
              {t('showcase.form.fileLabel')}
            </label>
            <input
              id="showcase-file"
              ref={fileRef}
              type="file"
              class="dash-input"
              accept="image/png,image/jpeg,image/webp"
              required
            />
          </div>
        )}

        <div class="dash-field">
          <label class="dash-label" htmlFor="showcase-caption">
            {t('showcase.form.captionLabel')}
          </label>
          <input
            id="showcase-caption"
            type="text"
            class="dash-input"
            maxLength={SHOWCASE_CAPTION_MAX_CHARS}
            value={caption}
            onInput={(e) => setCaption((e.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <button type="submit" class="dash-btn dash-btn--primary" disabled={busy}>
          {t('showcase.form.submitBtn')}
        </button>
      </form>

      {submittedFlash ? (
        <p class="dash-saved-note" role="status">
          {t('showcase.pendingNotice')}
        </p>
      ) : null}

      {error ? (
        <p class="dash-error-text" role="alert">
          {t('showcase.error')}
        </p>
      ) : null}

      {items.length === 0 ? (
        <p class="dash-muted">{t('showcase.empty')}</p>
      ) : (
        <ul class="dash-list">
          {items.map((item) => (
            <li key={item.id} class="dash-list-row">
              <div class="dash-stack">
                <span class="dash-badge">
                  {item.status === 'pending'
                    ? t('showcase.status.pending')
                    : t('showcase.status.approved')}
                </span>
                {item.kind === 'image' && item.imageUrl ? (
                  <img
                    src={item.imageUrl}
                    alt={item.caption || t('showcase.kind.image')}
                    loading="lazy"
                    decoding="async"
                  />
                ) : null}
                {item.kind === 'clip' && item.clipUrl ? (
                  <a
                    href={item.clipUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="dash-link"
                  >
                    {item.clipUrl}
                  </a>
                ) : null}
                {item.caption ? <p class="dash-text">{item.caption}</p> : null}
                <div class="dash-data-actions">
                  {item.authorId === userId || isStaff ? (
                    <button
                      type="button"
                      class="dash-btn dash-btn--ghost"
                      disabled={busy}
                      onClick={() => {
                        void handleDelete(item.id);
                      }}
                    >
                      {t('showcase.deleteBtn')}
                    </button>
                  ) : null}
                  {item.status === 'approved' && item.authorId !== userId ? (
                    <button
                      type="button"
                      class="dash-btn dash-btn--secondary"
                      disabled={busy}
                      onClick={() => {
                        void handleReport(item.id);
                      }}
                    >
                      {t('showcase.reportBtn')}
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
