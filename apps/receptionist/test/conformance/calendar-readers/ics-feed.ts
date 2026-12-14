// Conformance subject for `calendar.ics-feed` (J3.18).
import { Secret } from '@cardea/conversation';
import { CALENDAR_ICS_FEED_ID, createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { buildIcs, startFakeCalendarServer } from '../../support/fake-calendar.js';
import type { CalendarReaderSubjectFile } from '../calendar.suite.js';

export const subject: CalendarReaderSubjectFile = {
  id: CALENDAR_ICS_FEED_ID,
  async create() {
    const insideUid = 'evt-inside-001@example.com';
    const outsideUid = 'evt-outside-002@example.com';
    const body = buildIcs([
      [
        'BEGIN:VEVENT',
        `UID:${insideUid}`,
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'SUMMARY:Intro sync',
        'DESCRIPTION:Agenda for intro sync',
        'LOCATION:https://meet.example.com/abc-defg-hij',
        'ORGANIZER:mailto:organiser@example.com',
        'ATTENDEE:mailto:desk@example.com',
        'STATUS:CONFIRMED',
        'SEQUENCE:1',
        'END:VEVENT',
      ].join('\r\n'),
      [
        'BEGIN:VEVENT',
        `UID:${outsideUid}`,
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261230T100000Z',
        'DTEND:20261230T103000Z',
        'SUMMARY:Far future event',
        'STATUS:CONFIRMED',
        'END:VEVENT',
      ].join('\r\n'),
    ]);

    const server = await startFakeCalendarServer({ body });
    const reader = createIcsFeedReader({
      getFeedUrl: async () => Secret.of(server.url),
      allowPrivate: true,
      fetchImpl: server.fetchImpl,
    });

    return {
      reader,
      fixture: {
        window: {
          from: '2026-12-14T00:00:00.000Z',
          to: '2026-12-21T00:00:00.000Z',
        },
        insideUid,
        outsideUid,
      },
      async dispose() {
        await server.close();
      },
    };
  },
};
