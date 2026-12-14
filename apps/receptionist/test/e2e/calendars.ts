// The three calendar adapters of this build over their fake servers, behind one `fetch` (J3-13): what a
// person types to choose each, and one way to say what the calendar holds. Example domains and invented
// values only; nothing reaches a network.
import { CALENDAR_CALDAV_ID } from '../../src/adapters/calendar/caldav/index.js';
import { CALENDAR_GOOGLE_ID } from '../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { DESK, HOST } from '../support/calendar-double.js';
import { buildIcs, caldavAccount, startFakeCalendarServer } from '../support/fake-calendar.js';
import { CLIENT_ID, fakeGoogle, googleEvent, googleFields } from '../support/fake-google-calendar.js';
import { caldavReplies, FEED_FIELD, type Replies } from '../wizard/calendar-support.js';

export const CALENDARS = [CALENDAR_ICS_FEED_ID, CALENDAR_CALDAV_ID, CALENDAR_GOOGLE_ID] as const;
export type CalendarId = (typeof CALENDARS)[number];

/** Each secret of a calendar holds a marker of its own, to be looked for where it must not be. */
export const CALENDAR_SECRETS = {
  feed: 'https://calendar.example.com/private-MARKER-FEED-51c2/basic.ics',
  password: 'MARKER-DAV-PASSWORD-8e1f',
  clientSecret: 'MARKER-GOOGLE-CLIENT-2a90',
  refreshToken: 'MARKER-GOOGLE-REFRESH-6d3b',
  access: 'MARKER-GOOGLE-ACCESS-f07c',
} as const;

const MINUTE = 60_000;

export interface CalendarEntry {
  uid: string;
  /** When it starts, in ms; it lasts half an hour. */
  start: number;
  title?: string;
  description?: string;
  location?: string;
  organiser?: string;
  /** Who is invited; the receptionist when not given. */
  attendees?: readonly string[];
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
const escaped = (text: string) =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/([,;])/g, '\\$1')
    .replace(/\n/g, '\\n');

function vevent({ uid, start, title = '', description = '', location = '', ...who }: CalendarEntry): string {
  const { organiser = HOST, attendees = [DESK] } = who;
  return [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp(start - 60 * MINUTE)}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(start + 30 * MINUTE)}`,
    `SUMMARY:${escaped(title)}`,
    `DESCRIPTION:${escaped(description)}`,
    `LOCATION:${escaped(location)}`,
    `ORGANIZER:mailto:${organiser}`,
    ...attendees.map((address) => `ATTENDEE:mailto:${address}`),
    'END:VEVENT',
  ].join('\r\n');
}

export async function fakeCalendars() {
  const feed = await startFakeCalendarServer();
  const dav = await startFakeCalendarServer();
  const google = await fakeGoogle();
  Object.assign(google, { clientSecret: CALENDAR_SECRETS.clientSecret, refreshToken: CALENDAR_SECRETS.refreshToken });
  let access = 0;
  google.nextAccess = () => {
    access += 1;
    return `${CALENDAR_SECRETS.access}-${access}`;
  };
  const account = { username: 'desk', password: CALENDAR_SECRETS.password };
  const davOrigin = new URL('/', dav.url).href;

  const fetchImpl: FetchLike = (input, init) => {
    const url = String(input);
    if (url === CALENDAR_SECRETS.feed) return feed.fetchImpl(feed.url, init);
    if (url.startsWith(davOrigin)) return dav.fetchImpl(input, init);
    return google.fetchImpl(input, init);
  };

  const fakes = {
    fetchImpl,
    google,
    /** What each server was asked so far. */
    asked: (id: CalendarId): number => {
      const server = { [CALENDAR_ICS_FEED_ID]: feed, [CALENDAR_CALDAV_ID]: dav, [CALENDAR_GOOGLE_ID]: google.server }[
        id
      ];
      return server?.requestCount ?? 0;
    },
    /** What the calendar holds from now on. */
    serve(id: CalendarId, entries: readonly CalendarEntry[]): void {
      if (id === CALENDAR_ICS_FEED_ID) feed.setBehavior({ body: buildIcs(entries.map(vevent)) });
      else if (id === CALENDAR_CALDAV_ID) {
        const served = entries.map((entry) => buildIcs([vevent(entry)]));
        dav.setBehavior(caldavAccount({ ...account, calendars: [{ name: 'Desk', id: 'desk', entries: served }] }));
      } else {
        google.items = entries.map((entry) =>
          googleEvent(entry.uid, new Date(entry.start).toISOString(), {
            summary: entry.title ?? '',
            description: entry.description ?? '',
            location: entry.location ?? '',
            organizer: { email: entry.organiser ?? HOST },
            attendees: (entry.attendees ?? [DESK]).map((email) => ({ email, responseStatus: 'needsAction' })),
          }),
        );
      }
    },
    /** What a person types in the calendar step of the wizard to use this one. */
    replies(id: CalendarId): Replies {
      if (id === CALENDAR_CALDAV_ID) return caldavReplies({ ...account, server: davOrigin, calendar: '1. Desk' });
      const invited = { 'adapters.calendar': id, 'meetings.invite_address': DESK };
      if (id === CALENDAR_ICS_FEED_ID) return { ...invited, [FEED_FIELD]: CALENDAR_SECRETS.feed };
      return { ...invited, [googleFields.client]: CLIENT_ID, [googleFields.secret]: google.clientSecret };
    },
    async close() {
      await Promise.all([feed.close(), dav.close(), google.close()]);
    },
  };
  for (const id of CALENDARS) fakes.serve(id, []);
  return fakes;
}
export type FakeCalendars = Awaited<ReturnType<typeof fakeCalendars>>;
