// J3.23: malformed event skipped without stopping the rest, truncated feed says complete: false,
// non-calendar fails with a reason enum and no text from the response.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { CalendarReadError } from '../../../src/contracts/calendar.js';
import { buildIcs, startFakeCalendarServer } from '../../support/fake-calendar.js';

const WINDOW = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };

describe('calendar.ics-feed malformed handling (J3.23)', () => {
  it('a bad event does not stop the rest', async () => {
    const server = await startFakeCalendarServer();
    try {
      const reader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        maxBytes: 4096,
        fetchImpl: server.fetchImpl,
      });

      // 1. One malformed event (missing DTSTART) between two good ones.
      server.setBehavior({
        body: buildIcs([
          [
            'BEGIN:VEVENT',
            'UID:good-1@example.com',
            'DTSTART:20261215T100000Z',
            'DTEND:20261215T103000Z',
            'SUMMARY:Good one',
            'END:VEVENT',
          ].join('\r\n'),
          [
            'BEGIN:VEVENT',
            'UID:bad-2@example.com',
            'SUMMARY:Missing start date',
            'END:VEVENT',
          ].join('\r\n'),
          [
            'BEGIN:VEVENT',
            'UID:good-3@example.com',
            'DTSTART:20261216T100000Z',
            'DTEND:20261216T103000Z',
            'SUMMARY:Good two',
            'END:VEVENT',
          ].join('\r\n'),
        ]),
      });
      const partial = await reader.list(WINDOW, AbortSignal.timeout(5_000));
      expect(partial.events.map((e) => e.uid)).toEqual(['good-1@example.com', 'good-3@example.com']);
      expect(partial.skipped).toBe(1);
      expect(partial.complete).toBe(false);

      // 2. Feed cut at the size cap says complete: false.
      const prefix = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:cut-1@example.com',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'SUMMARY:Before cut',
        'END:VEVENT',
        '',
      ].join('\r\n');
      server.setBehavior({ streamBytes: { prefix, totalBytes: 64 * 1024 } });
      const cut = await reader.list(WINDOW, AbortSignal.timeout(5_000));
      expect(cut.complete).toBe(false);

      // 3. Not a calendar at all: fails with enum reason and NO text from the response.
      const responseMarker = 'RESPONSE-BODY-MARKER-999';
      server.setBehavior({ body: `<html><body>${responseMarker}</body></html>`, contentType: 'text/html' });
      let caught: unknown;
      try {
        await reader.list(WINDOW, AbortSignal.timeout(5_000));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CalendarReadError);
      expect((caught as CalendarReadError).reason).toBe('invalid_calendar');
      expect((caught as Error).message).not.toContain(responseMarker);
    } finally {
      await server.close();
    }
  });
});
