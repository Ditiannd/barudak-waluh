import { useState } from 'preact/hooks';
import type {
  ServerSpaceCardConfig,
  ServerSpaceCategory,
  ServerSpaceId,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';
import {
  SERVER_SPACE_FILTERS,
  filterServerSpaces,
  type ServerSpaceFilter,
} from '../lib/server-spaces';

export interface ServerSpacesProps {
  cards: readonly ServerSpaceCardConfig[];
  locale: Locale;
}

const CHIP_LABEL_KEYS: Record<ServerSpaceFilter, MessageKey> = {
  all: 'inside.chip.all',
  chat: 'inside.chip.chat',
  voice: 'inside.chip.voice',
  game: 'inside.chip.game',
  info: 'inside.chip.info',
  help: 'inside.chip.help',
};

const CATEGORY_TAG_KEYS: Record<ServerSpaceCategory, MessageKey> = {
  chat: 'inside.chip.chat',
  voice: 'inside.chip.voice',
  game: 'inside.chip.game',
  info: 'inside.chip.info',
  help: 'inside.chip.help',
};

const CARD_COPY_KEYS: Record<ServerSpaceId, { title: MessageKey; body: MessageKey }> = {
  chat: { title: 'inside.card.chat.title', body: 'inside.card.chat.body' },
  voiceRooms: { title: 'inside.card.voiceRooms.title', body: 'inside.card.voiceRooms.body' },
  arcade: { title: 'inside.card.arcade.title', body: 'inside.card.arcade.body' },
  music: { title: 'inside.card.music.title', body: 'inside.card.music.body' },
  info: { title: 'inside.card.info.title', body: 'inside.card.info.body' },
  help: { title: 'inside.card.help.title', body: 'inside.card.help.body' },
};

/** Interactive Isi server channel-group cards with category filter chips (TB-002 / BW-02). */
export default function ServerSpaces({ cards, locale }: ServerSpacesProps) {
  const t = createTranslator(locale);
  const [activeFilter, setActiveFilter] = useState<ServerSpaceFilter>('all');
  const [swapTick, setSwapTick] = useState(0);

  const visibleCards = filterServerSpaces(cards, activeFilter);
  const swapClass = swapTick === 0 ? '' : swapTick % 2 === 1 ? 'inside-swap-a' : 'inside-swap-b';

  function handleSelect(filter: ServerSpaceFilter) {
    if (filter === activeFilter) {
      return;
    }
    setActiveFilter(filter);
    setSwapTick((prev) => prev + 1);
  }

  return (
    <div class="inside-wrap">
      <div class="inside-header">
        <div>
          <h2 class="inside-heading">{t('inside.heading')}</h2>
          <p class="inside-helper">{t('inside.helper')}</p>
        </div>

        <div class="inside-chips" role="group" aria-label={t('inside.filterLabel')}>
          {SERVER_SPACE_FILTERS.map((filter) => {
            const isActive = filter === activeFilter;
            return (
              <button
                key={filter}
                type="button"
                class={`inside-chip${isActive ? ' is-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => handleSelect(filter)}
              >
                {t(CHIP_LABEL_KEYS[filter])}
              </button>
            );
          })}
        </div>
      </div>

      {visibleCards.length === 0 ? (
        <div class="inside-empty" role="status">
          <p>{t('inside.emptyCategory')}</p>
        </div>
      ) : (
        <div class={`inside-grid ${swapClass}`.trim()}>
          {visibleCards.map((card) => {
            const copy = CARD_COPY_KEYS[card.id];
            return (
              <article key={card.id} class="card inside-card" data-category={card.category}>
                <div class="inside-card-top">
                  <span class="inside-card-tag">{t(CATEGORY_TAG_KEYS[card.category])}</span>
                  <svg class="inside-card-arrow" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M5 10H15M15 10L10.5 5.5M15 10L10.5 14.5"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </div>
                <h3 class="inside-card-title" data-site-content={copy.title}>
                  {t(copy.title)}
                </h3>
                <p class="inside-card-body" data-site-content={copy.body}>
                  {t(copy.body)}
                </p>
                <div class="inside-channel-list">
                  {card.channels.map((channel) => (
                    <span key={channel} class="inside-channel-pill">
                      {channel}
                    </span>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
