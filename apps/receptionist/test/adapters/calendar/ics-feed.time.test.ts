// J3.20: time zones, all-day events, floating-time events, and recurring series with moved & cancelled occurrences.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { buildIcs, startFakeCalendarServer } from '../../support/fake-calendar.js';

describe('calendar.ics-feed time and recurrence (J3.20)', () => {
  it('time zones, all-day and recurrence', async () => {
    const body = buildIcs([
      // 1. America/New_York (EST = UTC-5 in December): 09:00 EST -> 14:00Z
      [
        'BEGIN:VEVENT',
        'UID:tz-ny@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART;TZID=America/New_York:20261215T090000',
        'DTEND;TZID=America/New_York:20261215T093000',
        'SUMMARY:New York sync',
        'END:VEVENT',
      ].join('\r\n'),
      // 2. Europe/Prague (CET = UTC+1 in December): 15:00 CET -> 14:00Z
      [
        'BEGIN:VEVENT',
        'UID:tz-prague@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART;TZID=Europe/Prague:20261215T150000',
        'DTEND;TZID=Europe/Prague:20261215T160000',
        'SUMMARY:Prague sync',
        'END:VEVENT',
      ].join('\r\n'),
      // 3. Asia/Tokyo (JST = UTC+9): 23:00 JST -> 14:00Z
      [
        'BEGIN:VEVENT',
        'UID:tz-tokyo@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART;TZID=Asia/Tokyo:20261215T230000',
        'DTEND;TZID=Asia/Tokyo:20261215T233000',
        'SUMMARY:Tokyo sync',
        'END:VEVENT',
      ].join('\r\n'),
      // 4. All-day event (must be dropped)
      [
        'BEGIN:VEVENT',
        'UID:all-day@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART;VALUE=DATE:20261216',
        'DTEND;VALUE=DATE:20261217',
        'SUMMARY:Company holiday',
        'END:VEVENT',
      ].join('\r\n'),
      // 5. Floating-time event (interpreted in defaultTimeZone = UTC)
      [
        'BEGIN:VEVENT',
        'UID:floating@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261216T120000',
        'DTEND:20261216T124500',
        'SUMMARY:Floating check-in',
        'END:VEVENT',
      ].join('\r\n'),
      // 6. Weekly series (3 occurrences in a 21-day window) with 2nd moved and 3rd cancelled
      [
        'BEGIN:VEVENT',
        'UID:weekly-series@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'RRULE:FREQ=WEEKLY;COUNT=3',
        'SUMMARY:Weekly standup',
        'SEQUENCE:0',
        'END:VEVENT',
      ].join('\r\n'),
      [
        'BEGIN:VEVENT',
        'UID:weekly-series@example.com',
        'RECURRENCE-ID:20261222T100000Z',
        'DTSTAMP:20261214T090000Z',
        'DTSTART:20261222T110000Z',
        'DTEND:20261222T113000Z',
        'SUMMARY:Weekly standup (moved)',
        'SEQUENCE:1',
        'END:VEVENT',
      ].join('\r\n'),
      [
        'BEGIN:VEVENT',
        'UID:weekly-series@example.com',
        'RECURRENCE-ID:20261229T100000Z',
        'DTSTAMP:20261214T090000Z',
        'DTSTART:20261229T100000Z',
        'DTEND:20261229T103000Z',
        'SUMMARY:Weekly standup',
        'STATUS:CANCELLED',
        'SEQUENCE:2',
        'END:VEVENT',
      ].join('\r\n'),
    ]);

    const server = await startFakeCalendarServer({ body });
    try {
      const reader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        fetchImpl: server.fetchImpl,
      });
      const result = await reader.list(
        { from: '2026-12-14T00:00:00.000Z', to: '2027-01-04T00:00:00.000Z' },
        AbortSignal.timeout(5_000),
      );
      expect(result.complete).toBe(true);
      expect(result.skipped).toBe(0);

      // All-day event dropped
      expect(result.events.find((e) => e.uid === 'all-day@example.com')).toBeUndefined();

      // Three time zones all convert to 14:00Z
      expect(result.events.find((e) => e.uid === 'tz-ny@example.com')?.start).toBe('2026-12-15T14:00:00.000Z');
      expect(result.events.find((e) => e.uid === 'tz-prague@example.com')?.start).toBe('2026-12-15T14:00:00.000Z');
      expect(result.events.find((e) => e.uid === 'tz-tokyo@example.com')?.start).toBe('2026-12-15T14:00:00.000Z');

      // Floating time
      expect(result.events.find((e) => e.uid === 'floating@example.com')?.start).toBe('2026-12-16T12:00:00.000Z');

      // Weekly series: 3 occurrences with same uid, distinct originalStart
      const series = result.events
        .filter((e) => e.uid === 'weekly-series@example.com')
        .sort((a, b) => a.originalStart.localeCompare(b.originalStart));
      expect(series).toHaveLength(3);
      expect(series[0]?.originalStart).toBe('2026-12-15T10:00:00.000Z');
      expect(series[0]?.start).toBe('2026-12-15T10:00:00.000Z');
      expect(series[0]?.status).toBe('confirmed');

      expect(series[1]?.originalStart).toBe('2026-12-22T10:00:00.000Z');
      expect(series[1]?.start).toBe('2026-12-22T11:00:00.000Z');
      expect(series[1]?.sequence).toBe(1);

      expect(series[2]?.originalStart).toBe('2026-12-29T10:00:00.000Z');
      expect(series[2]?.status).toBe('cancelled');
      expect(series[2]?.sequence).toBe(2);
    } finally {
      await server.close();
    }
  });
});
