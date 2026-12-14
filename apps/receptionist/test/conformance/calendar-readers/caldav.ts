// Conformance subject for `calendar.caldav` (J3.52).
import { Secret } from '@cardea/conversation';
import { CALENDAR_CALDAV_ID, createCaldavReader } from '../../../src/adapters/calendar/caldav/index.js';
import { buildIcs, caldavAccount, caldavPath, startFakeCalendarServer } from '../../support/fake-calendar.js';
import type { CalendarReaderSubjectFile } from '../calendar.suite.js';

const event = (uid: string, day: string) =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261214T080000Z',
    `DTSTART:${day}T100000Z`,
    `DTEND:${day}T103000Z`,
    'SUMMARY:Intro sync',
    'LOCATION:https://meet.example.com/abc-defg-hij',
    'ORGANIZER:mailto:organiser@example.com',
    'ATTENDEE:mailto:desk@example.com',
    'END:VEVENT',
  ].join('\r\n');

export const subject: CalendarReaderSubjectFile = {
  id: CALENDAR_CALDAV_ID,
  async create() {
    const insideUid = 'evt-inside-001@example.com';
    const outsideUid = 'evt-outside-002@example.com';
    const account = { username: 'desk', password: 'example-app-password' };
    const entries = [buildIcs([event(insideUid, '20261215')]), buildIcs([event(outsideUid, '20261230')])];
    const server = await startFakeCalendarServer(
      caldavAccount({ ...account, calendars: [{ id: 'work', name: 'Work', entries }] }),
    );
    const origin = new URL('/', server.url);
    const reader = createCaldavReader({
      settings: { server: origin.href, allowPrivate: true },
      username: async () => Secret.of(account.username),
      password: async () => Secret.of(account.password),
      calendar: async () => Secret.of(new URL(caldavPath(account, 'work'), origin).href),
      fetchImpl: server.fetchImpl,
    });
    return {
      reader,
      fixture: {
        window: { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
        insideUid,
        outsideUid,
      },
      dispose: () => server.close(),
    };
  },
};
