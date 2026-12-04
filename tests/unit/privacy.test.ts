import { describe, expect, it } from 'vitest';
import {
  ConsentUpdateRequestSchema,
  ProfileUpdateRequestSchema,
  buildConsentMap,
} from '@barudak-waluh/shared';

describe('privacy consent and member profile schemas (T-012 / N8)', () => {
  it('normalizes granted consent scopes into a complete boolean map', () => {
    expect(buildConsentMap([])).toEqual({
      guest_chat_anon: false,
      peek_messages: false,
      song_and_game: false,
      booster_wall: false,
      live_badge: false,
    });
    expect(buildConsentMap(['peek_messages', 'booster_wall', 'unknown_ignored'])).toEqual({
      guest_chat_anon: false,
      peek_messages: true,
      song_and_game: false,
      booster_wall: true,
      live_badge: false,
    });
  });

  it('rejects unknown fields, invalid scopes, invalid accents, and empty profile updates', () => {
    expect(
      ConsentUpdateRequestSchema.safeParse({ scope: 'peek_messages', granted: true }).success,
    ).toBe(true);
    expect(
      ConsentUpdateRequestSchema.safeParse({ scope: 'invalid_scope', granted: true }).success,
    ).toBe(false);
    expect(
      ConsentUpdateRequestSchema.safeParse({
        scope: 'peek_messages',
        granted: true,
        extra: 'blocked',
      }).success,
    ).toBe(false);

    expect(ProfileUpdateRequestSchema.safeParse({ accent: 'amber' }).success).toBe(true);
    expect(ProfileUpdateRequestSchema.safeParse({ accent: 'neon-pink' }).success).toBe(false);
    expect(ProfileUpdateRequestSchema.safeParse({}).success).toBe(false);
  });
});
