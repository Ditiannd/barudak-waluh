import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  SHOWCASE_CAPTION_MAX_CHARS,
  ShowcaseListResponseSchema,
  type AuthRole,
  type ShowcaseItem,
  type ShowcaseKind,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import {
  ShowcaseImagePrepError,
  prepareShowcaseImage,
  type PreparedShowcaseImage,
} from '../lib/showcase-image';

export interface ShowcaseBoardProps {
  locale: Locale;
  userId: string;
  role: AuthRole;
  csrfToken: string;
}

function mapResponseStatusToErrorKey(status: number): MessageKey {
  if (status === 429) {
    return 'showcase.errorRateLimit';
  }
  if (status === 413) {
    return 'showcase.errorTooLarge';
  }
  if (status === 401 || status === 403) {
    return 'showcase.errorAuth';
  }
  if (status === 503) {
    return 'showcase.errorUnavailable';
  }
  return 'showcase.error';
}

/**
 * Showcase board (TB-027 / BW-31):
 * Members upload PNG/JPEG/WebP screenshots (auto-downscaled in memory to <= 1600 px and
 * re-encoded/metadata-stripped in R2) or paste YouTube/Twitch clip links. Items stay pending
 * until staff approval; authors can delete their own items, and members can report items back
 * to the staff queue.
 */
export default function ShowcaseBoard({ locale, userId, role, csrfToken }: ShowcaseBoardProps) {
  const t = createTranslator(locale);
  const [enabled, setEnabled] = useState(false);
  const [items, setItems] = useState<ShowcaseItem[]>([]);
  const [kind, setKind] = useState<ShowcaseKind>('clip');
  const [clipUrl, setClipUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [preparingFile, setPreparingFile] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [submittedFlash, setSubmittedFlash] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const prepPromiseRef = useRef<Promise<PreparedShowcaseImage> | null>(null);
  const prepGenRef = useRef(0);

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

  const handleKindChange = (nextKind: ShowcaseKind) => {
    prepGenRef.current += 1;
    prepPromiseRef.current = null;
    setPreparingFile(false);
    setErrorKey(null);
    setSubmittedFlash(false);
    setKind(nextKind);
  };

  const handleFileChange = (ev: Event) => {
    const input = ev.currentTarget as HTMLInputElement;
    const selected = input.files?.[0];
    setErrorKey(null);
    setSubmittedFlash(false);
    prepGenRef.current += 1;
    const gen = prepGenRef.current;

    if (!selected) {
      prepPromiseRef.current = null;
      setPreparingFile(false);
      return;
    }

    // Materialize and downscale immediately while iOS Safari's PHPicker file grant is fresh.
    setPreparingFile(true);
    const task = prepareShowcaseImage(selected);
    prepPromiseRef.current = task;
    void task.then(
      () => {
        if (prepGenRef.current === gen) {
          setPreparingFile(false);
        }
      },
      (err: unknown) => {
        if (prepGenRef.current !== gen) {
          return;
        }
        prepPromiseRef.current = null;
        setPreparingFile(false);
        if (fileRef.current) {
          fileRef.current.value = '';
        }
        setErrorKey(
          err instanceof ShowcaseImagePrepError && err.reason === 'too_large'
            ? 'showcase.errorTooLarge'
            : 'showcase.error',
        );
      },
    );
  };

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    setErrorKey(null);
    setSubmittedFlash(false);
    setBusy(true);
    try {
      let res: Response;
      if (kind === 'image') {
        let pendingPrep = prepPromiseRef.current;
        if (!pendingPrep) {
          const fallbackFile = fileRef.current?.files?.[0];
          if (!fallbackFile) {
            setErrorKey('showcase.error');
            return;
          }
          pendingPrep = prepareShowcaseImage(fallbackFile);
          prepPromiseRef.current = pendingPrep;
        }
        const prepared = await pendingPrep;
        const formData = new FormData();
        formData.append('file', prepared.blob, prepared.fileName);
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
        setErrorKey(mapResponseStatusToErrorKey(res.status));
        return;
      }
      setClipUrl('');
      setCaption('');
      prepGenRef.current += 1;
      prepPromiseRef.current = null;
      setPreparingFile(false);
      if (fileRef.current) {
        fileRef.current.value = '';
      }
      setSubmittedFlash(true);
      await loadItems();
    } catch (err) {
      setErrorKey(
        err instanceof ShowcaseImagePrepError && err.reason === 'too_large'
          ? 'showcase.errorTooLarge'
          : 'showcase.error',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setErrorKey(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/showcase/${id}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setErrorKey(mapResponseStatusToErrorKey(res.status));
        return;
      }
      await loadItems();
    } catch {
      setErrorKey('showcase.error');
    } finally {
      setBusy(false);
    }
  };

  const handleReport = async (id: number) => {
    setErrorKey(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/showcase/${id}/report`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      });
      if (!res.ok) {
        setErrorKey(mapResponseStatusToErrorKey(res.status));
        return;
      }
      await loadItems();
    } catch {
      setErrorKey('showcase.error');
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
            onChange={(e) =>
              handleKindChange((e.currentTarget as HTMLSelectElement).value as ShowcaseKind)
            }
          >
            <option value="clip">{t('showcase.kind.clip')}</option>
            <option value="image">{t('showcase.kind.image')}</option>
          </select>
        </div>

        {kind === 'clip' ? (
          <div key="clip-field" class="dash-field">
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
          <div key="image-field" class="dash-field">
            <label class="dash-label" htmlFor="showcase-file">
              {t('showcase.form.fileLabel')}
            </label>
            <input
              id="showcase-file"
              ref={fileRef}
              type="file"
              class="dash-input"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileChange}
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

        <button type="submit" class="dash-btn dash-btn--primary" disabled={busy || preparingFile}>
          {t('showcase.form.submitBtn')}
        </button>
      </form>

      {submittedFlash ? (
        <p class="dash-saved-note" role="status">
          {t('showcase.pendingNotice')}
        </p>
      ) : null}

      {errorKey ? (
        <p class="dash-error-text" role="alert">
          {t(errorKey)}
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
