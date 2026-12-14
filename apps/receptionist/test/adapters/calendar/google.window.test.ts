// J3.62: every read gives the whole window, and one that could not finish says so.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type FakeGoogle, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { failure, googleReader, signal, WINDOW } from './google-rig.js';

const uid = (n: number) => `event-000${n}@example.com`;
const at = (n: number) => `2026-12-15T1${n}:00:00Z`;

let google: FakeGoogle;
beforeEach(async () => {
  google = await fakeGoogle([1, 2, 3, 4, 5].map((n) => googleEvent(uid(n), at(n))));
});
afterEach(() => google.close());

const uids = (events: readonly { uid: string }[]) => events.map((event) => event.uid);

it('always the whole window', async () => {
  const reader = googleReader(google);
  const first = await reader.list(WINDOW, signal());
  expect(first).toMatchObject({ complete: true, skipped: 0 });
  expect(uids(first.events)).toEqual([1, 2, 3, 4, 5].map(uid));
  // Three pages, each for the same window and with every occurrence on its own.
  const pages = google.server.requests
    .filter(({ method }) => method === 'GET')
    .map(({ path }) => Object.fromEntries(new URL(path, 'http://127.0.0.1').searchParams));
  expect(pages.map(({ pageToken }) => pageToken)).toEqual([undefined, '2', '4']);
  for (const page of pages) {
    expect(page).toMatchObject({ timeMin: WINDOW.from, timeMax: WINDOW.to, singleEvents: 'true' });
    expect(page).not.toHaveProperty('syncToken');
  }

  google.items = google.items.filter(({ iCalUID }) => iCalUID !== uid(2));
  const second = await reader.list(WINDOW, signal());
  expect(second.complete).toBe(true);
  expect(uids(second.events)).toEqual([1, 3, 4, 5].map(uid));

  google.pageAnswers = [undefined, { status: 500, body: 'Backend Error' }];
  const third = await reader.list(WINDOW, signal());
  expect(third.complete).toBe(false);
  expect(uids(third.events)).toEqual([1, 3].map(uid));
});

it('the first page failing is a failed read', async () => {
  const refused = [
    [{ status: 500 }, 'provider_error'],
    [{ status: 403 }, 'provider_error'],
    [{ status: 429 }, 'provider_error'],
    [{ status: 404 }, 'provider_error'],
    [{ status: 200, body: '<html>Sign in</html>' }, 'provider_error'],
    [{ status: 200, body: '[]' }, 'provider_error'],
    [{ redirectTo: 'https://elsewhere.example/' }, 'redirect_blocked'],
  ] as const;
  for (const [answer, reason] of refused) {
    google.pageAnswers = [answer];
    expect((await failure(googleReader(google).list(WINDOW, signal()))).reason).toBe(reason);
  }
  // A page that is cut off says nothing that can be relied on.
  expect((await failure(googleReader(google, { maxBytes: 600 }).list(WINDOW, signal()))).reason).toBe('size_cap');
});

it('one odd event hides no other, and whole days are no meetings', async () => {
  google.pageSize = 10;
  google.items = [
    googleEvent(uid(1), at(1), { recurringEventId: 'x', originalStartTime: { dateTime: '2026-12-15T09:00:00+01:00' } }),
    googleEvent(uid(2), at(2), { start: { date: '2026-12-15' }, end: { date: '2026-12-16' } }),
    googleEvent(uid(3), at(3), {
      attendees: [{ displayName: 'No address' }, { email: 'desk@example.com' }],
      organizer: {},
    }),
    { ...googleEvent(uid(4), at(4)), iCalUID: undefined },
  ];
  const read = await googleReader(google).list(WINDOW, signal());
  expect(read).toMatchObject({ complete: false, skipped: 1 });
  expect(read.events.map((event) => [event.uid, event.originalStart, event.start])).toEqual([
    [uid(1), '2026-12-15T08:00:00.000Z', '2026-12-15T11:00:00.000Z'],
    [uid(3), '2026-12-15T13:00:00.000Z', '2026-12-15T13:00:00.000Z'],
  ]);
  expect(read.events[1]?.attendees).toEqual([{ address: 'desk@example.com' }]);
  expect(read.events[1]?.organiser).toBeUndefined();
});

it('a calendar that never ends is cut', async () => {
  google.pageAnswers = Array.from({ length: 30 }, () => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ items: [], nextPageToken: 'again' }),
  }));
  const read = await googleReader(google).list(WINDOW, signal());
  expect(read).toEqual({ events: [], complete: false, skipped: 0 });
  expect(google.pageAnswers).toHaveLength(10);
});
