import { describe, expect, it } from 'vitest';
import {
  DISCORD_EVENT_STATUS,
  aggregateLiveGames,
  transformScheduledEvents,
  type WidgetMemberView,
} from '@barudak-waluh/shared';

describe('Live game aggregation and scheduled events transform (TB-003 / BW-03)', () => {
  it('groups online members by game name case-insensitively and sorts by playerCount desc', () => {
    const members: WidgetMemberView[] = [
      {
        id: '1',
        name: 'Ayu',
        status: 'online',
        avatarUrl: null,
        gameName: 'VALORANT',
        channelId: null,
      },
      {
        id: '2',
        name: 'Budi',
        status: 'online',
        avatarUrl: null,
        gameName: 'valorant',
        channelId: null,
      },
      {
        id: '3',
        name: 'Citra',
        status: 'idle',
        avatarUrl: null,
        gameName: 'Minecraft',
        channelId: null,
      },
      { id: '4', name: 'Dina', status: 'online', avatarUrl: null, gameName: null, channelId: null },
    ];

    const grouped = aggregateLiveGames(members);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.name).toBe('VALORANT');
    expect(grouped[0]?.playerCount).toBe(2);
    expect(grouped[0]?.players.map((p) => p.name)).toEqual(['Ayu', 'Budi']);
    expect(grouped[1]?.name).toBe('Minecraft');
    expect(grouped[1]?.playerCount).toBe(1);
  });

  it('filters scheduled events to active/upcoming only, sorts active-first, and cleans text', () => {
    const raw = [
      {
        id: '100000000000000101',
        name: 'Completed Past Event',
        scheduled_start_time: '2026-11-01T12:00:00.000Z',
        status: DISCORD_EVENT_STATUS.COMPLETED,
      },
      {
        id: '100000000000000102',
        name: 'Later Mabar',
        description: 'Main\u202Esantai',
        scheduled_start_time: '2026-12-10T13:00:00.000Z',
        status: DISCORD_EVENT_STATUS.SCHEDULED,
        entity_metadata: { location: 'Voice WALUH' },
        user_count: 5,
      },
      {
        id: '100000000000000103',
        name: 'Active Now',
        scheduled_start_time: '2026-12-03T12:00:00.000Z',
        status: DISCORD_EVENT_STATUS.ACTIVE,
        user_count: 3,
      },
      {
        id: '100000000000000104',
        name: 'Canceled Event',
        scheduled_start_time: '2026-12-05T12:00:00.000Z',
        status: DISCORD_EVENT_STATUS.CANCELED,
      },
    ];

    const events = transformScheduledEvents(raw);
    expect(events.map((e) => e.id)).toEqual(['100000000000000103', '100000000000000102']);
    expect(events[0]?.status).toBe('active');
    expect(events[1]?.status).toBe('scheduled');
    expect(events[1]?.description).toBe('Main santai');
    expect(events[1]?.location).toBe('Voice WALUH');
    expect(events[1]?.userCount).toBe(5);
  });
});
