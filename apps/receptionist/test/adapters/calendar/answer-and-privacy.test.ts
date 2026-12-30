// PANT-4248: whose meeting it is, what the operator answered and whether it is private are read where the service
// says so, and stay unknown where it does not. Nothing is guessed.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_CONCIERGE_SCOPE } from '../../../src/adapters/calendar/google/index.js';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import type { CalendarEvent } from '../../../src/contracts/calendar.js';
import { calcomBooking, calcomReader, fakeCalcom } from '../../support/fake-calcom-calendar.js';
import { buildIcs, startFakeCalendarServer } from '../../support/fake-calendar.js';
import { calendlyEvent, fakeCalendly } from '../../support/fake-calendly-calendar.js';
import { type FakeGoogle, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { calendlyReader } from './calendly-rig.js';
import { googleReader, signal, WINDOW } from './google-rig.js';

const START = new Date(Date.parse(WINDOW.from) + 3_600_000).toISOString();
const ME = 'me@example.com';
const SHARED_ID = 'c_0123456789';
/** Google's own ending for a calendar that is no person's own. */
const SHARED = `${SHARED_ID}@group.calendar.google.com`;
const said = (events: readonly CalendarEvent[]) =>
  Object.fromEntries(events.map(({ uid, answer, private: hidden }) => [uid.replace(/@.*/, ''), [answer, hidden]]));

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function googleWith(calendar: string, items: ReturnType<typeof googleEvent>[]): Promise<FakeGoogle> {
  const google = await fakeGoogle();
  closers.push(() => google.close());
  google.scope = GOOGLE_CONCIERGE_SCOPE;
  google.pageSize = 50;
  google.account = ME;
  google.calendars.set(ME, []);
  google.calendars.set(calendar, items);
  return google;
}
const me = (responseStatus?: string) => ({ email: ME, self: true, ...(responseStatus ? { responseStatus } : {}) });
const other = { email: 'other@example.net', responseStatus: 'accepted' };

describe('the answer and the privacy mark of an event (PANT-4248)', () => {
  it('Google: what the calendar’s own person answered, and never what another guest did', async () => {
    const event = (name: string, change: Record<string, unknown>) => googleEvent(`${name}@example.com`, START, change);
    const google = await googleWith(ME, [
      event('mine', { organizer: { email: ME, self: true }, attendees: undefined }),
      event('mine-declined', { organizer: { email: ME, self: true }, attendees: [me('declined')] }),
      event('yes', { attendees: [other, me('accepted')] }),
      event('maybe', { attendees: [other, me('tentative')] }),
      event('no', { attendees: [other, me('declined')] }),
      event('open', { attendees: [other, me('needsAction')] }),
      event('not-a-guest', { attendees: [other] }),
      event('no-status', { attendees: [me()] }),
      event('new-status', { attendees: [me('toString')] }),
      event('out-of-an-email', { eventType: 'fromGmail', organizer: { email: ME, self: true } }),
    ]);
    const { events } = await googleReader(google).others.read(ME, WINDOW, signal());
    expect(said(events.map(({ event }) => event))).toEqual({
      mine: ['organised', false],
      'mine-declined': ['declined', false],
      yes: ['accepted', false],
      maybe: ['tentative', false],
      no: ['declined', false],
      open: ['unanswered', false],
      'not-a-guest': [undefined, false],
      'no-status': [undefined, false],
      'new-status': [undefined, false],
      'out-of-an-email': [undefined, false],
    });
  });

  it('Google: private and confidential are private, and a mark it does not know is unknown', async () => {
    const google = await googleWith(
      ME,
      ['default', 'public', 'private', 'confidential', 'secret'].map((visibility) =>
        googleEvent(`${visibility}@example.com`, START, { visibility }),
      ),
    );
    const { events } = await googleReader(google).others.read(ME, WINDOW, signal());
    expect(
      Object.fromEntries(
        Object.entries(said(events.map(({ event }) => event))).map(([name, [, hidden]]) => [name, hidden]),
      ),
    ).toEqual({
      default: false,
      public: false,
      private: true,
      confidential: true,
      secret: undefined,
    });
  });

  it('Google: on a calendar that is no person’s own, only what the account made or accepted counts', async () => {
    const event = (name: string, change: Record<string, unknown>) =>
      googleEvent(`${name}@example.com`, START, { organizer: { email: SHARED, self: true }, ...change });
    const google = await googleWith(SHARED, [
      event('mine', { creator: { email: ME.toUpperCase() }, attendees: undefined }),
      event('of-a-colleague', { creator: { email: 'other@example.net' }, attendees: undefined }),
      event('accepted', {
        creator: { email: 'other@example.net' },
        attendees: [{ email: ME, responseStatus: 'accepted' }],
      }),
      event('calendar-accepted', { attendees: [{ email: SHARED, self: true, responseStatus: 'accepted' }] }),
    ]);
    const { events } = await googleReader(google).others.read(SHARED, WINDOW, signal());
    expect(said(events.map(({ event }) => event))).toEqual({
      mine: ['organised', false],
      'of-a-colleague': [undefined, false],
      accepted: ['accepted', false],
      'calendar-accepted': [undefined, false],
    });
  });

  it('Google: says which calendars the account owns', async () => {
    const google = await googleWith('team@example.com', []);
    google.owned.add(ME);
    expect(await googleReader(google).others.list(signal())).toEqual([
      { id: ME, name: `Calendar ${ME}`, owned: true },
      { id: 'team@example.com', name: 'Calendar team@example.com' },
    ]);
  });

  it('Cal.com: a waiting or refused booking says so; an accepted one is no answer of the host', async () => {
    const calcom = await fakeCalcom(
      (['accepted', 'pending', 'awaiting_host', 'rejected'] as const).map((status) =>
        calcomBooking(status, START, { icsUid: undefined, status }),
      ),
      { pageSize: 10 },
    );
    closers.push(() => calcom.close());
    expect(said((await calcomReader(calcom).list(WINDOW, signal())).events)).toEqual({
      accepted: [undefined, undefined],
      pending: ['unanswered', undefined],
      awaiting_host: ['unanswered', undefined],
      rejected: ['declined', undefined],
    });
  });

  it('Calendly says neither', async () => {
    const calendly = fakeCalendly([calendlyEvent('one', START, { name: 'Intro' })], {});
    expect(said((await calendlyReader(calendly).list(WINDOW, signal())).events)).toEqual({
      one: [undefined, undefined],
    });
  });

  it('a feed says whether an event is private when it has the mark, and never whose answer it holds', async () => {
    const event = (name: string, ...lines: string[]) =>
      [
        'BEGIN:VEVENT',
        `UID:${name}@example.com`,
        'DTSTAMP:20261214T080000Z',
        'DTSTART:20261215T140000Z',
        'DTEND:20261215T143000Z',
        ...lines,
        'END:VEVENT',
      ].join('\r\n');
    const server = await startFakeCalendarServer();
    closers.push(() => server.close());
    server.setBehavior({
      status: 200,
      contentType: 'text/calendar; charset=utf-8',
      body: buildIcs([
        event('silent', `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${ME}`),
        event('public', 'CLASS:PUBLIC'),
        event('private', 'CLASS:PRIVATE'),
        event('other', 'CLASS:X-TEAM'),
      ]),
    });
    const reader = createIcsFeedReader({
      getFeedUrl: async () => Secret.of(server.url),
      allowPrivate: true,
      fetchImpl: server.fetchImpl,
    });
    const window = { from: '2026-12-15T00:00:00.000Z', to: '2026-12-16T00:00:00.000Z' };
    expect(said((await reader.list(window, signal())).events)).toEqual({
      silent: [undefined, undefined],
      public: [undefined, false],
      private: [undefined, true],
      other: [undefined, true],
    });
  });
});
