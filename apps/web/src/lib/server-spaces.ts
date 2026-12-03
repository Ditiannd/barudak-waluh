import type { ServerSpaceCardConfig, ServerSpaceCategory } from '@barudak-waluh/shared';

export type ServerSpaceFilter = 'all' | ServerSpaceCategory;

export const SERVER_SPACE_FILTERS: readonly ServerSpaceFilter[] = [
  'all',
  'chat',
  'voice',
  'game',
  'info',
  'help',
];

/** Filters configured server-space cards by category chip ('all' returns every card in order). */
export function filterServerSpaces(
  cards: readonly ServerSpaceCardConfig[],
  filter: ServerSpaceFilter,
): ServerSpaceCardConfig[] {
  if (filter === 'all') {
    return [...cards];
  }
  return cards.filter((card) => card.category === filter);
}
