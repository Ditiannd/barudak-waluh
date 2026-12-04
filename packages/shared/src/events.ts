import { z } from './zod-setup';

/** Discord Guild Scheduled Event status codes (docs/FACTS.md #50). */
export const DISCORD_EVENT_STATUS = {
  SCHEDULED: 1,
  ACTIVE: 2,
  COMPLETED: 3,
  CANCELED: 4,
} as const;

export const DiscordScheduledEventSchema = z.object({
  id: z.string().regex(/^\d{17,20}$/),
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  scheduled_start_time: z.string().min(1),
  scheduled_end_time: z.string().nullable().optional(),
  status: z.number().int(),
  entity_type: z.number().int().optional(),
  entity_metadata: z
    .object({
      location: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  user_count: z.number().int().nonnegative().optional(),
});

export const DiscordScheduledEventsListSchema = z.array(DiscordScheduledEventSchema);

export const PublicScheduledEventSchema = z.object({
  id: z.string().regex(/^\d{17,20}$/),
  name: z.string().min(1),
  description: z.string().nullable(),
  scheduledStartTime: z.string().min(1),
  scheduledEndTime: z.string().nullable(),
  status: z.enum(['scheduled', 'active']),
  location: z.string().nullable(),
  userCount: z.number().int().nonnegative(),
});

export type PublicScheduledEvent = z.infer<typeof PublicScheduledEventSchema>;

export const CachedEventsDataSchema = z.object({
  events: z.array(PublicScheduledEventSchema),
});

export type CachedEventsData = z.infer<typeof CachedEventsDataSchema>;

export const EventsResponseSchema = CachedEventsDataSchema.extend({
  updatedAt: z.string().min(1),
  stale: z.boolean(),
});

export type EventsResponse = z.infer<typeof EventsResponseSchema>;

export const EVENT_RSVP_STATUSES = ['going'] as const;
export const EventRsvpStatusSchema = z.enum(EVENT_RSVP_STATUSES);
export type EventRsvpStatus = z.infer<typeof EventRsvpStatusSchema>;

export const EventRsvpItemSchema = z.object({
  eventId: z.string().regex(/^\d{17,20}$/),
  status: EventRsvpStatusSchema,
  updatedAt: z.string().datetime(),
});

export type EventRsvpItem = z.infer<typeof EventRsvpItemSchema>;

export const MyEventRsvpsResponseSchema = z.object({
  rsvps: z.array(EventRsvpItemSchema),
});

export type MyEventRsvpsResponse = z.infer<typeof MyEventRsvpsResponseSchema>;

export const EventRsvpMutationResponseSchema = z.object({
  ok: z.literal(true),
  eventId: z.string().regex(/^\d{17,20}$/),
  joined: z.boolean(),
  rsvpCount: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});

export type EventRsvpMutationResponse = z.infer<typeof EventRsvpMutationResponseSchema>;

function cleanEventText(raw: string | null | undefined, maxLen: number): string | null {
  if (!raw) {
    return null;
  }
  const normalized = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) {
    return null;
  }
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

/**
 * Filters raw Discord guild scheduled events to active/upcoming items and sorts active-first,
 * then earliest scheduled start time (R5 string IDs, R6 safe plain text).
 */
export function transformScheduledEvents(raw: unknown): PublicScheduledEvent[] {
  const parsed = DiscordScheduledEventsListSchema.parse(raw);

  return parsed
    .filter(
      (event) =>
        event.status === DISCORD_EVENT_STATUS.SCHEDULED ||
        event.status === DISCORD_EVENT_STATUS.ACTIVE,
    )
    .map((event) => ({
      id: event.id,
      name: cleanEventText(event.name, 100) ?? event.name.slice(0, 100),
      description: cleanEventText(event.description, 280),
      scheduledStartTime: event.scheduled_start_time,
      scheduledEndTime: event.scheduled_end_time ?? null,
      status:
        event.status === DISCORD_EVENT_STATUS.ACTIVE ? ('active' as const) : ('scheduled' as const),
      location: cleanEventText(event.entity_metadata?.location, 100),
      userCount: event.user_count ?? 0,
    }))
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'active' ? -1 : 1;
      }
      return Date.parse(a.scheduledStartTime) - Date.parse(b.scheduledStartTime);
    });
}
