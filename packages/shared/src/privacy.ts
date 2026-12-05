import { z } from './zod-setup';

/** Four fixed member profile accent colours from docs/DESIGN.md section 11.1. */
export const PROFILE_ACCENTS = ['red', 'charcoal', 'amber', 'green'] as const;
export const ProfileAccentSchema = z.enum(PROFILE_ACCENTS);
export type ProfileAccent = z.infer<typeof ProfileAccentSchema>;
export const DEFAULT_PROFILE_ACCENT: ProfileAccent = 'red';

/** Canonical member privacy consent scopes (docs/BARUDAK-WALUH.md §6). */
export const CONSENT_SCOPES = [
  'guest_chat_anon',
  'peek_messages',
  'song_and_game',
  'booster_wall',
  'live_badge',
] as const;

export const ConsentScopeSchema = z.enum(CONSENT_SCOPES);
export type ConsentScope = z.infer<typeof ConsentScopeSchema>;

export const ConsentRecordSchema = z
  .object({
    guest_chat_anon: z.boolean(),
    peek_messages: z.boolean(),
    song_and_game: z.boolean(),
    booster_wall: z.boolean(),
    live_badge: z.boolean(),
  })
  .strict();

export type ConsentMap = z.infer<typeof ConsentRecordSchema>;

export const ConsentUpdateRequestSchema = z
  .object({
    scope: ConsentScopeSchema,
    granted: z.boolean(),
  })
  .strict();

export type ConsentUpdateRequest = z.infer<typeof ConsentUpdateRequestSchema>;

export const ProfileUpdateRequestSchema = z
  .object({
    accent: ProfileAccentSchema.optional(),
    consents: ConsentRecordSchema.partial().optional(),
  })
  .strict()
  .refine((val) => val.accent !== undefined || val.consents !== undefined, {
    message: 'At least one profile field or consent update is required',
  });

export type ProfileUpdateRequest = z.infer<typeof ProfileUpdateRequestSchema>;

export const MemberProfileResponseSchema = z.object({
  accent: ProfileAccentSchema,
  consents: ConsentRecordSchema,
  updatedAt: z.string().datetime().nullable(),
});

export type MemberProfileResponse = z.infer<typeof MemberProfileResponseSchema>;

export const MemberDataExportSchema = z.object({
  userId: z.string().regex(/^\d{17,20}$/),
  exportedAt: z.string().datetime(),
  profile: z.object({
    accent: ProfileAccentSchema,
    updatedAt: z.string().datetime().nullable(),
  }),
  consents: ConsentRecordSchema,
  appeals: z.array(
    z.object({
      id: z.number().int(),
      body: z.string(),
      status: z.string(),
      createdAt: z.string().datetime(),
    }),
  ),
  quotes: z.array(
    z.object({
      messageId: z.string(),
      channelId: z.string(),
      content: z.string(),
      hidden: z.boolean(),
      createdAt: z.string().datetime(),
    }),
  ),
  eventRsvps: z
    .array(
      z.object({
        eventId: z.string().regex(/^\d{17,20}$/),
        status: z.string(),
        updatedAt: z.string().datetime(),
      }),
    )
    .default([]),
  reports: z
    .array(
      z.object({
        id: z.number().int(),
        kind: z.string(),
        status: z.string(),
        body: z.string(),
        publicNote: z.string().nullable(),
        createdAt: z.string().datetime(),
        updatedAt: z.string().datetime(),
      }),
    )
    .default([]),
  welcomeProgress: z
    .array(
      z.object({
        step: z.string(),
        doneAt: z.string().datetime(),
      }),
    )
    .default([]),
  lfgPosts: z
    .array(
      z.object({
        id: z.number().int(),
        game: z.string(),
        note: z.string().nullable(),
        startsAt: z.string().datetime(),
        slots: z.number().int(),
        status: z.string(),
        createdAt: z.string().datetime(),
      }),
    )
    .default([]),
  ideas: z
    .array(
      z.object({
        id: z.number().int(),
        title: z.string(),
        body: z.string(),
        status: z.string(),
        createdAt: z.string().datetime(),
      }),
    )
    .default([]),
  giveawayEntries: z
    .array(
      z.object({
        giveawayId: z.number().int(),
        choice: z.string().nullable(),
      }),
    )
    .default([]),
  birthday: z
    .object({
      day: z.number().int().min(1).max(31),
      month: z.number().int().min(1).max(12),
      public: z.boolean(),
    })
    .nullable()
    .default(null),
  showcaseItems: z
    .array(
      z.object({
        id: z.number().int(),
        kind: z.string(),
        caption: z.string(),
        url: z.string().nullable(),
        status: z.string(),
        createdAt: z.string().datetime(),
      }),
    )
    .default([]),
  songs: z
    .array(
      z.object({
        id: z.number().int(),
        title: z.string(),
        artist: z.string(),
        url: z.string(),
        createdAt: z.string().datetime(),
      }),
    )
    .default([]),
  activeSessionCount: z.number().int().nonnegative(),
});

export type MemberDataExport = z.infer<typeof MemberDataExportSchema>;

/** Builds a normalized ConsentMap (false for every scope not present in D1 `consents`). */
export function buildConsentMap(grantedScopes: Iterable<string>): ConsentMap {
  const grantedSet = new Set(grantedScopes);
  return {
    guest_chat_anon: grantedSet.has('guest_chat_anon'),
    peek_messages: grantedSet.has('peek_messages'),
    song_and_game: grantedSet.has('song_and_game'),
    booster_wall: grantedSet.has('booster_wall'),
    live_badge: grantedSet.has('live_badge'),
  };
}
