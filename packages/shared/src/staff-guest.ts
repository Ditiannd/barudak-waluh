import { z } from './zod-setup';

const SNOWFLAKE_RE = /^\d{17,20}$/;
export const GUEST_SESSION_HASH_RE = /^[a-f0-9]{16,128}$/i;

/** Allowed mute durations for guest chat sessions (docs/BARUDAK-WALUH.md §4). */
export const GUEST_MUTE_DURATIONS = ['1h', '24h', 'permanent'] as const;
export const GuestMuteDurationSchema = z.enum(GUEST_MUTE_DURATIONS);
export type GuestMuteDuration = z.infer<typeof GuestMuteDurationSchema>;

export const GuestMuteRequestSchema = z
  .object({
    duration: GuestMuteDurationSchema,
  })
  .strict();

export type GuestMuteRequest = z.infer<typeof GuestMuteRequestSchema>;

export const GuestMuteResponseSchema = z.object({
  ok: z.literal(true),
  sessionHash: z.string().regex(GUEST_SESSION_HASH_RE),
  until: z.string().datetime().nullable(),
});

export type GuestMuteResponse = z.infer<typeof GuestMuteResponseSchema>;

export const GuestChatToggleRequestSchema = z
  .object({
    closed: z.boolean(),
  })
  .strict();

export type GuestChatToggleRequest = z.infer<typeof GuestChatToggleRequestSchema>;

export const GuestChatToggleResponseSchema = z.object({
  ok: z.literal(true),
  closed: z.boolean(),
  updatedAt: z.string().datetime(),
});

export type GuestChatToggleResponse = z.infer<typeof GuestChatToggleResponseSchema>;

export const StaffGuestMessageItemSchema = z.object({
  messageId: z.string().regex(SNOWFLAKE_RE),
  sessionHash: z.string().min(1),
  nickname: z.string().min(1),
  createdAt: z.string().datetime(),
  muted: z.boolean(),
});

export type StaffGuestMessageItem = z.infer<typeof StaffGuestMessageItemSchema>;

export const StaffGuestChatStateResponseSchema = z.object({
  closed: z.boolean(),
  messages: z.array(StaffGuestMessageItemSchema),
});

export type StaffGuestChatStateResponse = z.infer<typeof StaffGuestChatStateResponseSchema>;

export const StaffDeleteMessageResponseSchema = z.object({
  ok: z.literal(true),
  messageId: z.string().regex(SNOWFLAKE_RE),
});

export type StaffDeleteMessageResponse = z.infer<typeof StaffDeleteMessageResponseSchema>;

/** Computes Unix-second expiry timestamp for a guest mute duration (`null` = permanent). */
export function computeGuestMuteUntil(
  duration: GuestMuteDuration,
  nowSeconds: number,
): number | null {
  if (duration === '1h') {
    return nowSeconds + 3600;
  }
  if (duration === '24h') {
    return nowSeconds + 86_400;
  }
  return null;
}
