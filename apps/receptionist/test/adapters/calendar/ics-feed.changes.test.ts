// J3.21: two reads compared by uid, originalStart and sequence show moved, cancelled and vanished events.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { buildIcs, startFakeCalendarServer } from '../../support/fake-calendar.js';

describe('calendar.ics-feed change visibility (J3.21)', () => {
  it('moved, cancelled and vanished', async () => {
    const read1Body = buildIcs([
      [
        'BEGIN:VEVENT',
        'UID:series@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'RRULE:FREQ=DAILY;COUNT=2',
        'SUMMARY:Daily sync',
        'SEQUENCE:0',
        'END:VEVENT',
      ].join('\r\n'),
      [
        'BEGIN:VEVENT',
        'UID:vanish@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261217T150000Z',
        'DTEND:20261217T153000Z',
        'SUMMARY:One-off call',
        'SEQUENCE:0',
        'END:VEVENT',
      ].join('\r\n'),
    ]);

    const read2Body = buildIcs([
      [
        'BEGIN:VEVENT',
        'UID:series@example.com',
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'RRULE:FREQ=DAILY;COUNT=2',
        'SUMMARY:Daily sync',
        'SEQUENCE:0',
        'END:VEVENT',
      ].join('\r\n'),
      // First occurrence moved to 11:00Z
      [
        'BEGIN:VEVENT',
        'UID:series@example.com',
        'RECURRENCE-ID:20261215T100000Z',
        'DTSTAMP:20261214T090000Z',
        'DTSTART:20261215T110000Z',
        'DTEND:20261215T113000Z',
        'SUMMARY:Daily sync',
        'SEQUENCE:1',
        'END:VEVENT',
      ].join('\r\n'),
      // Second occurrence cancelled
      [
        'BEGIN:VEVENT',
        'UID:series@example.com',
        'RECURRENCE-ID:20261216T100000Z',
        'DTSTAMP:20261214T090000Z',
        'DTSTART:20261216T100000Z',
        'DTEND:20261216T103000Z',
        'SUMMARY:Daily sync',
        'STATUS:CANCELLED',
        'SEQUENCE:1',
        'END:VEVENT',
      ].join('\r\n'),
      // vanish@example.com removed from feed
    ]);

    const server = await startFakeCalendarServer({ body: read1Body });
    try {
      const reader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        fetchImpl: server.fetchImpl,
      });
      const window = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };

      const first = await reader.list(window, AbortSignal.timeout(5_000));
      expect(first.complete).toBe(true);
      expect(first.events).toHaveLength(3);

      server.setBehavior({ body: read2Body });
      const second = await reader.list(window, AbortSignal.timeout(5_000));
      expect(second.complete).toBe(true);

      const keyOf = (e: { uid: string; originalStart: string }) => `${e.uid}#${e.originalStart}`;
      const before = new Map(first.events.map((e) => [keyOf(e), e]));
      const after = new Map(second.events.map((e) => [keyOf(e), e]));

      const movedKey = 'series@example.com#2026-12-15T10:00:00.000Z';
      expect(before.get(movedKey)?.start).toBe('2026-12-15T10:00:00.000Z');
      expect(after.get(movedKey)?.start).toBe('2026-12-15T11:00:00.000Z');
      expect(after.get(movedKey)?.sequence).toBe(1);

      const cancelledKey = 'series@example.com#2026-12-16T10:00:00.000Z';
      expect(before.get(cancelledKey)?.status).toBe('confirmed');
      expect(after.get(cancelledKey)?.status).toBe('cancelled');
      expect(after.get(cancelledKey)?.sequence).toBe(1);

      const vanishedKey = 'vanish@example.com#2026-12-17T15:00:00.000Z';
      expect(before.has(vanishedKey)).toBe(true);
      expect(after.has(vanishedKey)).toBe(false);
    } finally {
      await server.close();
    }
  });
});
