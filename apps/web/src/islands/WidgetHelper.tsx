import { useEffect, useRef, useState } from 'preact/hooks';
import {
  DISCORD_WIDGET_STYLES,
  buildLocalWidgetImagePath,
  buildWidgetEmbedSnippets,
  type DiscordWidgetStyle,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface WidgetHelperProps {
  guildId: string;
  siteName: string;
  inviteUrl: string;
  locale: Locale;
}

type ImageLoadState = 'loading' | 'loaded' | 'error';
type SnippetKey = 'imageUrl' | 'markdown' | 'html';

const RESET_DELAY_MS = 2500;

const STYLE_LABEL_KEYS: Record<DiscordWidgetStyle, MessageKey> = {
  shield: 'widget.style.shield.label',
  banner1: 'widget.style.banner1.label',
  banner2: 'widget.style.banner2.label',
  banner3: 'widget.style.banner3.label',
  banner4: 'widget.style.banner4.label',
};

const STYLE_DESC_KEYS: Record<DiscordWidgetStyle, MessageKey> = {
  shield: 'widget.style.shield.desc',
  banner1: 'widget.style.banner1.desc',
  banner2: 'widget.style.banner2.desc',
  banner3: 'widget.style.banner3.desc',
  banner4: 'widget.style.banner4.desc',
};

function createInitialImageStates(): Record<DiscordWidgetStyle, ImageLoadState> {
  return {
    shield: 'loading',
    banner1: 'loading',
    banner2: 'loading',
    banner3: 'loading',
    banner4: 'loading',
  };
}

function createInitialRetryCounts(): Record<DiscordWidgetStyle, number> {
  return {
    shield: 0,
    banner1: 0,
    banner2: 0,
    banner3: 0,
    banner4: 0,
  };
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea fallback when clipboard API is unavailable.
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.className = 'sr-only';
  document.body.appendChild(textarea);
  textarea.select();

  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

/**
 * Interactive official Discord widget PNG gallery & embed snippet copier (`T-059` / `A2`).
 * Loads all 5 official styles via same-origin `/api/widget-image` so CSP `img-src` stays strict.
 */
export default function WidgetHelper({ guildId, siteName, inviteUrl, locale }: WidgetHelperProps) {
  const t = createTranslator(locale);
  const [selectedStyle, setSelectedStyle] = useState<DiscordWidgetStyle>('shield');
  const [imageStates, setImageStates] =
    useState<Record<DiscordWidgetStyle, ImageLoadState>>(createInitialImageStates);
  const [retryCounts, setRetryCounts] =
    useState<Record<DiscordWidgetStyle, number>>(createInitialRetryCounts);
  const [copiedKey, setCopiedKey] = useState<SnippetKey | null>(null);
  const [copiedLabel, setCopiedLabel] = useState<string>('');
  const [copyFailed, setCopyFailed] = useState<boolean>(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const snippets = buildWidgetEmbedSnippets({
    guildId,
    style: selectedStyle,
    siteName,
    inviteUrl,
  });

  const selectedStyleLabel = t(STYLE_LABEL_KEYS[selectedStyle]);

  const snippetItems: ReadonlyArray<{
    key: SnippetKey;
    label: string;
    value: string;
    rows: number;
  }> = [
    {
      key: 'imageUrl',
      label: t('widget.snippet.imageUrl'),
      value: snippets.imageUrl,
      rows: 2,
    },
    {
      key: 'markdown',
      label: t('widget.snippet.markdown'),
      value: snippets.markdown,
      rows: 2,
    },
    {
      key: 'html',
      label: t('widget.snippet.html'),
      value: snippets.html,
      rows: 3,
    },
  ];

  function markImageState(widgetStyle: DiscordWidgetStyle, next: ImageLoadState) {
    setImageStates((prev) =>
      prev[widgetStyle] === next ? prev : { ...prev, [widgetStyle]: next },
    );
  }

  function handleRetryImage(widgetStyle: DiscordWidgetStyle) {
    setImageStates((prev) => ({ ...prev, [widgetStyle]: 'loading' }));
    setRetryCounts((prev) => ({ ...prev, [widgetStyle]: prev[widgetStyle] + 1 }));
  }

  async function handleCopySnippet(key: SnippetKey, label: string, text: string) {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setCopiedLabel(label);
      setCopyFailed(false);
      timerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
        timerRef.current = null;
      }, RESET_DELAY_MS);
    } else {
      setCopiedKey(null);
      setCopyFailed(true);
    }
  }

  return (
    <div class="widget-helper">
      <section aria-labelledby="widget-styles-heading">
        <h2 id="widget-styles-heading" class="widget-section-heading">
          {t('widget.stylesHeading')}
        </h2>

        <div class="widget-grid" role="group" aria-label={t('widget.stylesGroupLabel')}>
          {DISCORD_WIDGET_STYLES.map((widgetStyle) => {
            const label = t(STYLE_LABEL_KEYS[widgetStyle]);
            const desc = t(STYLE_DESC_KEYS[widgetStyle]);
            const imgState = imageStates[widgetStyle];
            const isSelected = selectedStyle === widgetStyle;
            const imgSrc = buildLocalWidgetImagePath(widgetStyle);

            return (
              <article
                key={widgetStyle}
                class={`widget-style-card${isSelected ? ' is-selected' : ''}`}
              >
                <div class="widget-style-head">
                  <h3 class="widget-style-title">{label}</h3>
                  <p class="widget-style-desc">{desc}</p>
                </div>

                <div class="widget-media-frame">
                  {imgState === 'loading' && (
                    <div
                      class="widget-media-loading"
                      role="status"
                      aria-label={t('widget.imageLoading')}
                    />
                  )}

                  {imgState === 'error' ? (
                    <>
                      <p class="widget-media-error" role="status">
                        {t('widget.imageUnavailable')}
                      </p>
                      <button
                        type="button"
                        class="btn btn-secondary"
                        onClick={() => handleRetryImage(widgetStyle)}
                      >
                        {t('widget.retryImage')}
                      </button>
                    </>
                  ) : (
                    <img
                      key={`${widgetStyle}-${retryCounts[widgetStyle]}`}
                      class={`widget-media-img${imgState === 'loading' ? ' is-hidden' : ''}`}
                      src={imgSrc}
                      alt={t('widget.imageAlt', { name: siteName, style: label })}
                      loading="lazy"
                      onLoad={() => markImageState(widgetStyle, 'loaded')}
                      onError={() => markImageState(widgetStyle, 'error')}
                    />
                  )}
                </div>

                <div class="widget-style-actions">
                  <button
                    type="button"
                    class={`btn widget-select-btn ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedStyle(widgetStyle)}
                  >
                    {isSelected ? t('widget.selectedStyle') : t('widget.selectStyle')}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section class="widget-embed-card" aria-labelledby="widget-embed-heading">
        <div>
          <h2 id="widget-embed-heading" class="widget-section-heading">
            {t('widget.embedHeading', { style: selectedStyleLabel })}
          </h2>
          <p class="widget-embed-intro">{t('widget.embedIntro')}</p>
        </div>

        <div class="widget-snippet-list">
          {snippetItems.map((item) => {
            const isCopied = copiedKey === item.key;
            const inputId = `widget-snippet-${item.key}`;
            return (
              <div key={item.key} class="widget-snippet-item">
                <div class="widget-snippet-header">
                  <label class="widget-snippet-label" for={inputId}>
                    {item.label}
                  </label>
                  <button
                    type="button"
                    class={`btn btn-secondary widget-copy-btn${isCopied ? ' is-copied' : ''}`}
                    onClick={() => {
                      void handleCopySnippet(item.key, item.label, item.value);
                    }}
                  >
                    {isCopied ? t('widget.copied') : t('widget.copy')}
                  </button>
                </div>
                <textarea
                  id={inputId}
                  class="widget-snippet-box"
                  readOnly
                  rows={item.rows}
                  value={item.value}
                />
              </div>
            );
          })}
        </div>

        <p class={copyFailed ? 'widget-status-error' : 'sr-only'} role="status" aria-live="polite">
          {copyFailed
            ? t('widget.copyFailed')
            : copiedKey !== null
              ? t('widget.copiedStatus', { label: copiedLabel })
              : ''}
        </p>
      </section>
    </div>
  );
}
