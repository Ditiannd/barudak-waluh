import { describe, expect, it } from 'vitest';
import { TeamMemberSchema } from '@barudak-waluh/shared';
import hubConfig from '../../hub.config';
import { FAQ_ITEM_IDS, getConsentedTeamMembers } from '../../apps/web/src/lib/team-faq';

describe('Team consent validation and FAQ items (TB-007 / BW-07, BW-08)', () => {
  it('accepts valid consented team members and rejects unconsented or placeholder entries', () => {
    const valid = TeamMemberSchema.safeParse({
      name: 'Ditiannd',
      role: 'owner',
      bio: {
        id: 'Pengelola server Barudak Waluh.',
        en: 'Maintainer of the Barudak Waluh server.',
      },
      avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
      consented: true,
    });
    expect(valid.success).toBe(true);

    const unconsented = TeamMemberSchema.safeParse({
      name: 'Staff Satu',
      role: 'staff',
      bio: { id: 'Moderator', en: 'Moderator' },
      consented: false,
    });
    expect(unconsented.success).toBe(false);

    const placeholder = TeamMemberSchema.safeParse({
      name: '[NAMA]',
      role: 'staff',
      bio: { id: 'Moderator', en: 'Moderator' },
      consented: true,
    });
    expect(placeholder.success).toBe(false);

    const httpAvatar = TeamMemberSchema.safeParse({
      name: 'Staff Dua',
      role: 'staff',
      bio: { id: 'Moderator', en: 'Moderator' },
      avatarUrl: 'http://cdn.discordapp.com/embed/avatars/0.png',
      consented: true,
    });
    expect(httpAvatar.success).toBe(false);
  });

  it('keeps hub.config.ts team empty by default and exposes four FAQ items', () => {
    expect(hubConfig.team ?? []).toEqual([]);
    expect(getConsentedTeamMembers(hubConfig.team)).toEqual([]);
    expect(FAQ_ITEM_IDS).toEqual(['q1', 'q2', 'q3', 'q4']);

    const filtered = getConsentedTeamMembers([
      {
        name: 'Owner',
        role: 'owner',
        bio: { id: 'Bio ID', en: 'Bio EN' },
        consented: true,
      },
    ]);
    expect(filtered).toHaveLength(1);
  });
});
