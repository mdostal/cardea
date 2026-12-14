// J3.56: the CalDAV adapter holds the feed adapter's limits, and the user name and password go to the
// server they were given for and nowhere else.
import { Secret } from '@cardea/conversation';
import { afterEach, expect, it } from 'vitest';
import { caldavAccount, type FakeCalendarServer, startFakeCalendarServer } from '../../support/fake-calendar.js';
import { ACCOUNT, caldavRig, entry, failure, signal, WINDOW } from './caldav-rig.js';

const open: FakeCalendarServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()));
});

it('bounded, and credentials go to one host', async () => {
  const rig = await caldavRig();
  const elsewhere = await startFakeCalendarServer();
  open.push(rig.server, elsewhere);
  const { server, origin, reader } = rig;
  const both = (over: Parameters<typeof reader>[0] = {}) =>
    [() => reader(over).list(WINDOW, signal()), () => reader(over).calendars(signal())] as const;

  // Slow: given up at the time limit. Called off: at once, and nothing is asked.
  server.setBehavior({ delayMs: 5_000 });
  for (const read of both({ timeoutMs: 50 })) expect((await failure(read())).reason).toBe('timeout');
  const before = server.requestCount;
  expect((await failure(reader().list(WINDOW, AbortSignal.abort()))).reason).toBe('aborted');
  expect(server.requestCount).toBe(before);

  // More than the cap: half an answer is not used.
  server.setBehavior({ status: 207, contentType: 'application/xml', streamBytes: { totalBytes: 400_000 } });
  for (const read of both({ maxBytes: 10_000 })) expect((await failure(read())).reason).toBe('size_cap');

  // Sent on to another host, or to plain http: not followed, so nothing is sent there.
  for (const [redirectTo, reason] of [
    [elsewhere.url, 'redirect_blocked'],
    [server.httpUrl, 'insecure_url'],
  ] as const) {
    server.setBehavior({ status: 307, redirectTo });
    expect((await failure(reader().list(WINDOW, signal()))).reason).toBe(reason);
  }
  // A calendar address on another host is refused before a request, whoever wrote it.
  const other = Secret.of(new URL('/dav/calendars/desk/work/', elsewhere.url).href);
  expect((await failure(reader({ calendar: async () => other }).list(WINDOW, signal()))).reason).toBe(
    'redirect_blocked',
  );
  expect(elsewhere.requestCount).toBe(0);

  // Over plain http, with a password in it, or private without a yes: nothing is asked at all.
  server.resetCount();
  const withName = origin.href.replace('https://', 'https://desk:example@');
  for (const [settings, reason] of [
    [{ server: server.httpUrl, allowPrivate: true }, 'insecure_url'],
    [{ server: withName, allowPrivate: true }, 'insecure_url'],
    [{ server: origin.href }, 'private_address'],
  ] as const) {
    for (const read of both({ settings })) expect((await failure(read())).reason).toBe(reason);
  }
  expect(server.requestCount).toBe(0);
});

it('follows the server to its own pages, and offers no calendar of another host', async () => {
  const given = {
    ...ACCOUNT,
    calendars: [...ACCOUNT.calendars, { id: 'x', name: 'Two\u0007\n  <b>lines</b> \u202e' }],
  };
  const account = caldavAccount(given);
  const { server, reader } = await caldavRig(given);
  open.push(server);
  expect((await reader().calendars(signal())).map(({ name }) => name)).toEqual(['Work', 'Two <b>lines</b>']);

  server.setBehavior({
    answer: (request) => {
      const given = account.answer?.(request) ?? {};
      return { ...given, body: given.body?.replace('/dav/calendars/desk/x/', 'https://other.example.com/x/') };
    },
  });
  expect((await reader().calendars(signal())).map(({ name }) => name)).toEqual(['Work']);
});

it('one entry that is no calendar does not hide the others', async () => {
  const { server, reader } = await caldavRig({
    ...ACCOUNT,
    calendars: [{ id: 'work', name: 'Work', entries: ['not a calendar', entry('event-0002@example.com')] }],
  });
  open.push(server);
  const read = await reader().list(WINDOW, signal());
  expect(read.events.map(({ uid }) => uid)).toEqual(['event-0002@example.com']);
  expect(read).toMatchObject({ complete: false, skipped: 1 });

  const empty = await caldavRig({ ...ACCOUNT, calendars: [{ id: 'work', name: 'Work' }] });
  open.push(empty.server);
  expect(await empty.reader().list(WINDOW, signal())).toEqual({ events: [], complete: true, skipped: 0 });
});
