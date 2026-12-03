import { useState } from 'preact/hooks';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import { FAQ_ITEM_IDS, type FaqItemId } from '../lib/team-faq';

export interface FaqAccordionProps {
  locale: Locale;
}

const FAQ_COPY_KEYS: Record<FaqItemId, { q: MessageKey; a: MessageKey }> = {
  q1: { q: 'faq.q1', a: 'faq.a1' },
  q2: { q: 'faq.q2', a: 'faq.a2' },
  q3: { q: 'faq.q3', a: 'faq.a3' },
  q4: { q: 'faq.q4', a: 'faq.a4' },
};

/** Accessible FAQ accordion using CSS grid expansion and rotating plus-to-cross icon (`TB-007` / `BW-08`). */
export default function FaqAccordion({ locale }: FaqAccordionProps) {
  const t = createTranslator(locale);
  const [openId, setOpenId] = useState<FaqItemId | null>(null);

  function toggleItem(id: FaqItemId) {
    setOpenId((prev) => (prev === id ? null : id));
  }

  return (
    <div class="faq-list">
      {FAQ_ITEM_IDS.map((id) => {
        const isOpen = openId === id;
        const copy = FAQ_COPY_KEYS[id];
        const btnId = `faq-btn-${id}`;
        const panelId = `faq-panel-${id}`;

        return (
          <div key={id} class="faq-item">
            <h3 class="faq-question-heading">
              <button
                id={btnId}
                type="button"
                class="faq-trigger"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => toggleItem(id)}
              >
                <span class="faq-question-text">{t(copy.q)}</span>
                <svg class="faq-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M10 4V16M4 10H16"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
            </h3>
            <div
              id={panelId}
              role="region"
              aria-labelledby={btnId}
              class={`faq-panel${isOpen ? ' is-open' : ''}`}
            >
              <div class="faq-panel-inner">
                <p class="faq-answer">{t(copy.a)}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
