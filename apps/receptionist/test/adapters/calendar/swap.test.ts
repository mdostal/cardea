// J3.57: the same calendar read another way is the same calendar. Changing from the feed to CalDAV in the
// terminal keeps what each event is known by, so a held meeting stays the meeting it was.
import { afterEach, expect, it } from 'vitest';
import { CALENDAR_CALDAV_ID } from '../../../src/adapters/calendar/caldav/index.js';
import { FEED, type FeedHome, feedEvent, feedHome } from '../../meetings/service-rig.js';
import { MINUTE } from '../../meetings/store-rig.js';
import { STRANGER } from '../../support/calendar-double.js';
import { buildIcs, caldavAccount, caldavPath, startFakeCalendarServer } from '../../support/fake-calendar.js';
import { SLUG } from '../../support/fake-providers.js';
import { caldavReplies } from '../../wizard/calendar-support.js';
import { secretsEnv } from '../../wizard/setup-support.js';

const ACCOUNT = { username: 'desk', password: 'example-app-password' };
const SERVER = 'https://dav.example.com/';

let h: FeedHome | undefined;
let dav: Awaited<ReturnType<typeof startFakeCalendarServer>> | undefined;
afterEach(async () => {
  await h?.close();
  await dav?.close();
  h = undefined;
  dav = undefined;
});

it('swapping adapters keeps the events', { timeout: 60_000 }, async () => {
  const server = await startFakeCalendarServer();
  dav = server;
  h = await feedHome((url, init) => {
    const { origin, pathname } = new URL(String(url));
    if (`${origin}/` !== SERVER) throw new Error('another server was asked');
    return server.fetchImpl(new URL(pathname, server.url), init);
  });
  // A series from somebody the operator has not listed: every occurrence waits.
  const series = { start: h.in(60), lines: { ORGANIZER: `:mailto:${STRANGER}`, RRULE: 'FREQ=DAILY;COUNT=3' } };
  h.serve(series);
  const entries = [buildIcs([feedEvent(series)])];
  server.setBehavior(caldavAccount({ ...ACCOUNT, calendars: [{ id: 'work', name: 'Work', entries }] }));

  const service = await h.open();
  const known = () =>
    (h as FeedHome).withStore((_meetings, store) =>
      store.all<Record<string, string>>(
        'select id, event_uid, original_start, state, reason from meetings order by original_start',
      ),
    );
  const before = await known();
  expect(before).toHaveLength(3);
  expect(before.every(({ state }) => state === 'held')).toBe(true);

  await h.wizard({ ...caldavReplies({ ...ACCOUNT, server: SERVER, calendar: '1. Work' }) } as Record<string, string>);
  server.resetCount();
  await h.pass(MINUTE);
  const synced = await service.call('meetings.sync', { slug: SLUG });
  expect(synced.status).toBe(200);
  expect(server.requests.map(({ method, path }) => [method, path])).toContainEqual([
    'REPORT',
    caldavPath(ACCOUNT, 'work'),
  ]);
  expect(await known()).toEqual(before);

  // What the feed was read with stays where it was, for a person who goes back to it.
  const shown = await service.call('settings.show', { slug: SLUG });
  expect(JSON.stringify(shown.body)).toContain(CALENDAR_CALDAV_ID);
  expect(secretsEnv(h.home)).toContain(FEED);
});
