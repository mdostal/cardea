// One CalDAV account on a loopback server and a reader of its calendar, for the adapter's own tests.
import { Secret } from '@cardea/conversation';
import { type CaldavReaderOptions, createCaldavReader } from '../../../src/adapters/calendar/caldav/index.js';
import { CalendarReadError } from '../../../src/contracts/calendar.js';
import {
  buildIcs,
  caldavAccount,
  caldavPath,
  type FakeCaldavAccount,
  startFakeCalendarServer,
} from '../../support/fake-calendar.js';

export const WINDOW = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };
export const signal = () => AbortSignal.timeout(10_000);

export const entry = (uid: string): string =>
  buildIcs([
    ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20261215T100000Z', 'DTEND:20261215T103000Z', 'END:VEVENT'].join('\r\n'),
  ]);

export const ACCOUNT: FakeCaldavAccount = {
  username: 'desk',
  password: 'example-app-password',
  calendars: [{ id: 'work', name: 'Work', entries: [entry('event-0001@example.com')] }],
};

export async function caldavRig(account: FakeCaldavAccount = ACCOUNT) {
  const server = await startFakeCalendarServer(caldavAccount(account));
  const origin = new URL('/', server.url);
  return {
    server,
    origin,
    reader: (over: Partial<CaldavReaderOptions> = {}) =>
      createCaldavReader({
        settings: { server: origin.href, allowPrivate: true },
        username: async () => Secret.of(account.username),
        password: async () => Secret.of(account.password),
        calendar: async () => Secret.of(new URL(caldavPath(account, 'work'), origin).href),
        fetchImpl: server.fetchImpl,
        ...over,
      }),
  };
}

/** The reason a read failed with, and everything the error says. */
export async function failure(read: Promise<unknown>): Promise<{ reason: string; said: string }> {
  try {
    await read;
  } catch (error) {
    if (!(error instanceof CalendarReadError)) throw error;
    return {
      reason: error.reason,
      said: `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`,
    };
  }
  throw new Error('the read worked');
}
