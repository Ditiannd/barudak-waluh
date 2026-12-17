import { useEffect } from 'preact/hooks';
import {
  PublicSiteContentResponseSchema,
  normalizeCounterPath,
  type SiteContentKey,
  type SiteContentOverridesMap,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface SiteContentHydratorProps {
  locale: Locale;
}

const FAQ_SELECTOR_MAP: Readonly<Record<string, string>> = {
  'faq.q1': '#faq-btn-q1 .faq-question-text',
  'faq.a1': '#faq-panel-q1 .faq-answer',
  'faq.q2': '#faq-btn-q2 .faq-question-text',
  'faq.a2': '#faq-panel-q2 .faq-answer',
  'faq.q3': '#faq-btn-q3 .faq-question-text',
  'faq.a3': '#faq-panel-q3 .faq-answer',
  'faq.q4': '#faq-btn-q4 .faq-question-text',
  'faq.a4': '#faq-panel-q4 .faq-answer',
};

function setElementTextIfChanged(el: Element | null, nextText: string): void {
  if (el && el.textContent !== nextText) {
    el.textContent = nextText;
  }
}

/**
 * Applies validated plain-text overrides strictly via `.textContent` (`R6`, never `innerHTML`).
 */
export function applySiteContentOverridesToDom(
  root: ParentNode,
  entries: SiteContentOverridesMap,
): void {
  const nodes = root.querySelectorAll('[data-site-content]');
  for (const node of nodes) {
    const key = node.getAttribute('data-site-content') as SiteContentKey | null;
    const override = key ? entries[key] : undefined;
    if (typeof override === 'string' && override.length > 0) {
      setElementTextIfChanged(node, override);
    }
  }

  for (const [faqKey, selector] of Object.entries(FAQ_SELECTOR_MAP)) {
    const override = entries[faqKey as SiteContentKey];
    if (typeof override === 'string' && override.length > 0) {
      setElementTextIfChanged(root.querySelector(selector), override);
    }
  }
}

function hasInsideCardOverrides(entries: SiteContentOverridesMap): boolean {
  return Object.keys(entries).some((key) => key.startsWith('inside.card.'));
}

let pageViewPingSent = false;

function sendPageViewPing(): void {
  if (pageViewPingSent || typeof window === 'undefined') {
    return;
  }
  const normalizedPath = normalizeCounterPath(window.location.pathname);
  if (!normalizedPath) {
    return;
  }
  pageViewPingSent = true;
  void fetch('/api/metrics/pageview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: normalizedPath }),
    keepalive: true,
  }).catch(() => {
    // Best-effort aggregate counter; ignore offline or read-only failures silently.
  });
}

/**
 * Progressive-enhancement homepage hydrator (`TB-012` / `BW-14`, `BW-18`):
 * Fetches `GET /api/content?locale=<locale>` (cached 5 min) and applies non-empty Owner text
 * overrides via DOM `.textContent`. Leaves static Astro copy untouched when empty or offline.
 */
export default function SiteContentHydrator({ locale }: SiteContentHydratorProps) {
  useEffect(() => {
    const controller = new AbortController();
    let observer: MutationObserver | null = null;

    async function hydrate() {
      try {
        const res = await fetch(`/api/content?locale=${encodeURIComponent(locale)}`, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!res.ok) {
          return;
        }
        const parsed = PublicSiteContentResponseSchema.safeParse(await res.json());
        if (!parsed.success || Object.keys(parsed.data.entries).length === 0) {
          return;
        }

        const entries = parsed.data.entries;
        applySiteContentOverridesToDom(document, entries);

        const isiSection = document.getElementById('isi');
        if (isiSection && hasInsideCardOverrides(entries)) {
          observer = new MutationObserver(() => {
            applySiteContentOverridesToDom(isiSection, entries);
          });
          observer.observe(isiSection, { childList: true, subtree: true });
        }
      } catch {
        // Ignore network/abort errors; static Astro copy remains intact.
      }
    }

    const t = createTranslator(locale);
    const onLiveStatus = (ev: Event) => {
      const custom = ev as CustomEvent<{ onlineCount?: unknown }>;
      const count = custom.detail?.onlineCount;
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        const label = t('hero.onlineShort', { n: count });
        for (const node of document.querySelectorAll('[data-live-online]')) {
          setElementTextIfChanged(node, label);
        }
      }
    };
    window.addEventListener('bw:live-status', onLiveStatus);

    void hydrate();
    sendPageViewPing();
    return () => {
      window.removeEventListener('bw:live-status', onLiveStatus);
      controller.abort();
      observer?.disconnect();
    };
  }, [locale]);

  return null;
}
