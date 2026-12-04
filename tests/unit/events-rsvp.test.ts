import { describe, expect, it } from 'vitest';
import {
  EventRsvpItemSchema,
  EventRsvpMutationResponseSchema,
  MyEventRsvpsResponseSchema,
} from '@barudak-waluh/shared';

describe('Event RSVP schemas (TB-006 / BW-06)', () => {
  it('accepts valid Discord snowflake event IDs and going status', () => {
    const item = EventRsvpItemSchema.parse({
      eventId: '100000000000000501',
      status: 'going',
      updatedAt: '2026-12-04T03:00:00.000Z',
    });
    expect(item.eventId).toBe('100000000000000501');
    expect(item.status).toBe('going');

    const list = MyEventRsvpsResponseSchema.parse({ rsvps: [item] });
    expect(list.rsvps).toHaveLength(1);

    const mutation = EventRsvpMutationResponseSchema.parse({
      ok: true,
      eventId: '100000000000000501',
      joined: true,
      rsvpCount: 3,
      updatedAt: '2026-12-04T03:00:00.000Z',
    });
    expect(mutation.joined).toBe(true);
    expect(mutation.rsvpCount).toBe(3);
  });

  it('rejects non-snowflake event IDs and negative counts', () => {
    expect(
      EventRsvpItemSchema.safeParse({
        eventId: 'not-a-snowflake',
        status: 'going',
        updatedAt: '2026-12-04T03:00:00.000Z',
      }).success,
    ).toBe(false);

    expect(
      EventRsvpMutationResponseSchema.safeParse({
        ok: true,
        eventId: '100000000000000501',
        joined: true,
        rsvpCount: -1,
        updatedAt: '2026-12-04T03:00:00.000Z',
      }).success,
    ).toBe(false);
  });
});
