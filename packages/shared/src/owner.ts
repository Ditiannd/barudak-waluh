import { z } from './zod-setup';
import { LinkClickSourceTotalSchema } from './short-links';

/** Runtime boolean flags manageable by the Owner (TB-011 / BW-12, docs/DESIGN.md §6.2). */
export const OWNER_FLAG_KEYS = [
  'guest_chat_closed',
  'read_only_mode',
  'welcome_auto_role',
  'raid_lockdown_verify',
] as const;

export const OwnerFlagKeySchema = z.enum(OWNER_FLAG_KEYS);
export type OwnerFlagKey = z.infer<typeof OwnerFlagKeySchema>;

export const OwnerFlagUpdateRequestSchema = z
  .object({
    value: z.boolean(),
  })
  .strict();

export type OwnerFlagUpdateRequest = z.infer<typeof OwnerFlagUpdateRequestSchema>;

export const OwnerFlagResponseSchema = z.object({
  ok: z.literal(true),
  key: OwnerFlagKeySchema,
  value: z.boolean(),
  updatedAt: z.string().datetime(),
});

export type OwnerFlagResponse = z.infer<typeof OwnerFlagResponseSchema>;

export const OwnerHealthResponseSchema = z.object({
  d1: z.enum(['ok', 'unconfigured', 'error']),
  discordBotConfigured: z.boolean(),
  staffAlertWebhookConfigured: z.boolean(),
  flags: z.object({
    guest_chat_closed: z.boolean(),
    read_only_mode: z.boolean(),
    welcome_auto_role: z.boolean(),
    raid_lockdown_verify: z.boolean(),
  }),
  quota: z.object({
    workerRequestsLimit: z.number().int().positive(),
    warningRatio: z.number().positive(),
    activeSessions: z.number().int().nonnegative(),
    securityEvents24h: z.number().int().nonnegative(),
    auditLogs24h: z.number().int().nonnegative(),
  }),
  checkedAt: z.string().datetime(),
});

export type OwnerHealthResponse = z.infer<typeof OwnerHealthResponseSchema>;

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const BotRosterItemSchema = z.object({
  name: z.string().min(1).max(60),
  purpose: z.string().max(120).nullable(),
  link: z.string().refine(isSafeHttpsUrl, 'Link must use https://').nullable(),
  hidden: z.boolean(),
});

export type BotRosterItem = z.infer<typeof BotRosterItemSchema>;

export const BotRosterResponseSchema = z.object({
  bots: z.array(BotRosterItemSchema),
});

export type BotRosterResponse = z.infer<typeof BotRosterResponseSchema>;

export const BotRosterUpdateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    purpose: z.string().trim().max(120).nullable().optional(),
    link: z
      .string()
      .trim()
      .refine((v) => v === '' || isSafeHttpsUrl(v), 'Link must use https://')
      .nullable()
      .optional(),
  })
  .strict();

export type BotRosterUpdateRequest = z.infer<typeof BotRosterUpdateRequestSchema>;

export const OwnerLinksResponseSchema = z.object({
  totals: z.array(LinkClickSourceTotalSchema),
});

export type OwnerLinksResponse = z.infer<typeof OwnerLinksResponseSchema>;
