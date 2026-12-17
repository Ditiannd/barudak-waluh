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

export interface BuildEventIcsOptions {
  event: Pick<
    PublicScheduledEvent,
    'id' | 'name' | 'description' | 'scheduledStartTime' | 'scheduledEndTime' | 'location'
  >;
  siteUrl?: string | undefined;
  productId?: string | undefined;
  now?: Date | undefined;
}

const DEFAULT_ICS_DURATION_MS = 60 * 60 * 1000;
const DEFAULT_ICS_PRODID = '-//Barudak Waluh//Discord Web Hub//EN';
const ICS_FOLD_MAX_OCTETS = 75;
const utf8Encoder = new TextEncoder();

function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/[\p{Cc}\p{Cf}]+/gu, '')
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,'),
    )
    .join('\\n');
}

function foldIcsLine(line: string): string {
  if (utf8Encoder.encode(line).byteLength <= ICS_FOLD_MAX_OCTETS) {
    return line;
  }
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = ICS_FOLD_MAX_OCTETS;

  for (const ch of line) {
    const chBytes = utf8Encoder.encode(ch).byteLength;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = ICS_FOLD_MAX_OCTETS;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join('\r\n');
}

function parseSafeSiteOrigin(siteUrl: string | undefined): { host: string; url: string } | null {
  if (!siteUrl) {
    return null;
  }
  try {
    const parsed = new URL(siteUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return { host: parsed.hostname, url: `${parsed.origin}/#event` };
  } catch {
    return null;
  }
}

/**
 * Generates an RFC 5545 iCalendar (`.ics`) payload for a scheduled Discord event (T-024 / D8).
 * Uses CRLF line endings, RFC 5545 text escaping, UTC timestamps, 75-octet line folding,
 * and a 1-hour default duration when `scheduledEndTime` is absent.
 */
export function buildEventIcs(options: BuildEventIcsOptions): string {
  const { event } = options;
  const startMs = Date.parse(event.scheduledStartTime);
  if (!Number.isFinite(startMs)) {
    throw new Error('Invalid event scheduledStartTime');
  }
  const parsedEndMs = event.scheduledEndTime ? Date.parse(event.scheduledEndTime) : Number.NaN;
  const endMs =
    Number.isFinite(parsedEndMs) && parsedEndMs > startMs
      ? parsedEndMs
      : startMs + DEFAULT_ICS_DURATION_MS;

  const siteInfo = parseSafeSiteOrigin(options.siteUrl);
  const uidHost = siteInfo?.host ?? 'barudak-waluh.local';
  const prodId = escapeIcsText(options.productId ?? DEFAULT_ICS_PRODID);
  const dtStamp = formatIcsUtc(options.now ?? new Date());

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:discord-event-${event.id}@${uidHost}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${formatIcsUtc(new Date(startMs))}`,
    `DTEND:${formatIcsUtc(new Date(endMs))}`,
    `SUMMARY:${escapeIcsText(event.name)}`,
  ];

  if (event.description && event.description.trim().length > 0) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description.trim())}`);
  }
  if (event.location && event.location.trim().length > 0) {
    lines.push(`LOCATION:${escapeIcsText(event.location.trim())}`);
  }
  if (siteInfo) {
    lines.push(`URL:${siteInfo.url}`);
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/** Builds a safe ASCII `.ics` download filename for a scheduled event. */
export function buildEventIcsFilename(event: Pick<PublicScheduledEvent, 'id' | 'name'>): string {
  const slug = event.name
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug.length > 0 ? `${slug}-${event.id}.ics` : `event-${event.id}.ics`;
}
