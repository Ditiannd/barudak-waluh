import type { TeamMemberConfig } from '@barudak-waluh/shared';

export const FAQ_ITEM_IDS = ['q1', 'q2', 'q3', 'q4'] as const;
export type FaqItemId = (typeof FAQ_ITEM_IDS)[number];

/** Returns only consented team entries with non-empty name and localized bios (`PRODUCTION.md` §8, R9). */
export function getConsentedTeamMembers(team?: readonly TeamMemberConfig[]): TeamMemberConfig[] {
  if (!team || team.length === 0) {
    return [];
  }
  return team.filter(
    (member) =>
      member.consented === true &&
      member.name.trim().length > 0 &&
      member.bio.id.trim().length > 0 &&
      member.bio.en.trim().length > 0,
  );
}
