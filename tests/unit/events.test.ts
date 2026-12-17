import { describe, expect, it } from 'vitest';
import {
  buildEventIcs,
  buildEventIcsFilename,
  type PublicScheduledEvent,
} from '@barudak-waluh/shared';

const BASE_EVENT: PublicScheduledEvent = {
  id: '100000000000000501',
  name: 'Mabar Malam; Valorant, Ranked\\Chill',
  description: 'Line one\nLine two, with; semicolon and \\ backslash.',
  scheduledStartTime: '2026-12-20T13:00:00.000Z',
  scheduledEndTime: '2026-12-20T15:30:00.000Z',
  status: 'scheduled',
  location: 'Voice #1, Discord; Server',
  userCount: 14,
};

describe('RFC 5545 ICS calendar export (T-024 / D8)', () => {
  it('generates a valid CRLF-delimited VCALENDAR with escaped text, UTC timestamps, and metadata', () => {
    const ics = buildEventIcs({
      event: BASE_EVENT,
      siteUrl: 'https://barudakwaluh.dpdns.org',
      now: new Date('2026-12-17T06:00:00.000Z'),
    });

    // Must use CRLF line endings everywhere and end with CRLF.
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    expect(ics.replace(/\r\n/g, '')).not.toContain('\r');

    // Unfold RFC 5545 continuation lines before inspecting fields.
    const unfolded = ics.replace(/\r\n /g, '');
    const lines = unfolded.split('\r\n').filter(Boolean);

    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('PRODID:-//Barudak Waluh//Discord Web Hub//EN');
    expect(lines).toContain('CALSCALE:GREGORIAN');
    expect(lines).toContain('METHOD:PUBLISH');
    expect(lines).toContain('BEGIN:VEVENT');
    expect(lines).toContain('UID:discord-event-100000000000000501@barudakwaluh.dpdns.org');
    expect(lines).toContain('DTSTAMP:20261217T060000Z');
    expect(lines).toContain('DTSTART:20261220T130000Z');
    expect(lines).toContain('DTEND:20261220T153000Z');
    expect(lines).toContain('SUMMARY:Mabar Malam\\; Valorant\\, Ranked\\\\Chill');
    expect(lines).toContain(
      'DESCRIPTION:Line one\\nLine two\\, with\\; semicolon and \\\\ backslash.',
    );
    expect(lines).toContain('LOCATION:Voice #1\\, Discord\\; Server');
    expect(lines).toContain('URL:https://barudakwaluh.dpdns.org/#event');
    expect(lines).toContain('END:VEVENT');
    expect(lines[lines.length - 1]).toBe('END:VCALENDAR');
  });

  it('defaults DTEND to 1 hour after DTSTART when scheduledEndTime is missing or earlier', () => {
    const withoutEnd = buildEventIcs({
      event: { ...BASE_EVENT, scheduledEndTime: null, description: null, location: null },
      now: new Date('2026-12-17T06:00:00.000Z'),
    });
    expect(withoutEnd).toContain('DTSTART:20261220T130000Z\r\n');
    expect(withoutEnd).toContain('DTEND:20261220T140000Z\r\n');
    expect(withoutEnd).not.toContain('DESCRIPTION:');
    expect(withoutEnd).not.toContain('LOCATION:');
    expect(withoutEnd).not.toContain('URL:');

    const earlierEnd = buildEventIcs({
      event: { ...BASE_EVENT, scheduledEndTime: '2026-12-20T12:00:00.000Z' },
      now: new Date('2026-12-17T06:00:00.000Z'),
    });
    expect(earlierEnd).toContain('DTEND:20261220T140000Z\r\n');
  });

  it('folds lines exceeding 75 UTF-8 octets without corrupting content and strips control chars', () => {
    const longDesc = 'Ajak teman-teman mabar santai malam ini! '.repeat(4);
    const ics = buildEventIcs({
      event: {
        ...BASE_EVENT,
        name: 'Nobar\u0000Film\u0007Malam',
        description: longDesc,
      },
      now: new Date('2026-12-17T06:00:00.000Z'),
    });

    const rawLines = ics.split('\r\n').filter(Boolean);
    const encoder = new TextEncoder();
    for (const line of rawLines) {
      expect(encoder.encode(line).byteLength).toBeLessThanOrEqual(75);
    }

    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('SUMMARY:NobarFilmMalam\r\n');
    expect(unfolded).toContain(`DESCRIPTION:${longDesc.trim()}\r\n`);
  });

  it('throws on invalid scheduledStartTime', () => {
    expect(() =>
      buildEventIcs({
        event: { ...BASE_EVENT, scheduledStartTime: 'not-a-date' },
      }),
    ).toThrow(/scheduledStartTime/i);
  });

  it('builds safe ASCII .ics filenames', () => {
    expect(
      buildEventIcsFilename({ id: '100000000000000501', name: 'Mabar Malam! (Valorant)' }),
    ).toBe('mabar-malam-valorant-100000000000000501.ics');
    expect(buildEventIcsFilename({ id: '100000000000000502', name: '!!!' })).toBe(
      'event-100000000000000502.ics',
    );
  });
});
