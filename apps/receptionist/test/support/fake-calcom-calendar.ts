// Fake Cal.com API v2 server for tests (d4-calendar-calcom).
// Uses `startFakeCalendarServer` on loopback; nothing touches the network.

import { Secret } from '@cardea/conversation';
import {
  CALCOM_API_VERSION,
  CALCOM_DEFAULT_BASE_URL,
  type CalcomReaderOptions,
  createCalcomReader,
} from '../../src/adapters/calendar/calcom/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/index.js';
import { type FakeCalendarBehavior, type FakeCalendarServer, startFakeCalendarServer } from './fake-calendar.js';

export type CalcomBooking = Record<string, unknown>;

export const calcomBooking = (uid: string, start: string, change: CalcomBooking = {}): CalcomBooking => ({
  id: 100,
  uid,
  icsUid: uid,
  title: 'Intro sync',
  description: '',
  status: 'accepted',
  start,
  end: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
  location: '',
  hosts: [{ id: 1, name: 'Host Person', email: 'host@example.com' }],
  attendees: [{ name: 'Desk', email: 'desk@example.com' }],
  ...change,
});

export interface FakeCalcom {
  server: FakeCalendarServer;
  /** Routes requests for `baseUrl` (default `https://api.cal.com`) to the local fake server. */
  fetchImpl: FetchLike;
  apiKey: string;
  baseUrl: string;
  bookings: CalcomBooking[];
  pageSize: number;
  /** Optional per-request overrides consumed in order; `undefined` uses normal pagination. */
  pageAnswers: (FakeCalendarBehavior | undefined)[];
  /** `cal-api-version` header values observed on requests. */
  apiVersions: (string | null)[];
  close(): Promise<void>;
}

const json = (status: number, body: unknown): FakeCalendarBehavior => ({
  status,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(body),
});

export async function fakeCalcom(
  bookings: CalcomBooking[] = [],
  options: { apiKey?: string; baseUrl?: string; pageSize?: number } = {},
): Promise<FakeCalcom> {
  const server = await startFakeCalendarServer();
  const baseUrl = options.baseUrl ?? CALCOM_DEFAULT_BASE_URL;
  const expectedOrigin = new URL(baseUrl).origin;

  const calcom: FakeCalcom = {
    server,
    apiKey: options.apiKey ?? 'calcom-test-key-test_key_0001',
    baseUrl,
    bookings: [...bookings],
    pageSize: options.pageSize ?? 2,
    pageAnswers: [],
    apiVersions: [],
    fetchImpl: async (input, init) => {
      const target = new URL(String(input));
      if (target.origin !== expectedOrigin) {
        throw new Error(`unexpected host in fakeCalcom: ${target.origin}`);
      }
      const headers = new Headers(init?.headers);
      calcom.apiVersions.push(headers.get('cal-api-version'));
      return server.fetchImpl(new URL(target.pathname + target.search, server.url), init);
    },
    close: () => server.close(),
  };

  server.setBehavior({
    answer(req) {
      const override = calcom.pageAnswers.shift();
      if (override !== undefined) return override;

      if (req.authorization !== `Bearer ${calcom.apiKey}`) {
        return json(401, { status: 'error', error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } });
      }
      const lastVersion = calcom.apiVersions[calcom.apiVersions.length - 1];
      if (lastVersion !== CALCOM_API_VERSION) {
        return json(400, { status: 'error', error: { code: 'BAD_REQUEST', message: 'Missing cal-api-version' } });
      }

      const url = new URL(req.path, 'http://127.0.0.1');
      if (url.pathname !== '/v2/bookings') {
        return json(404, { status: 'error', error: { code: 'NOT_FOUND' } });
      }

      const afterStart = url.searchParams.get('afterStart');
      const beforeEnd = url.searchParams.get('beforeEnd');
      const cursor = url.searchParams.get('cursor');
      const fromMs = afterStart ? Date.parse(afterStart) : Number.NEGATIVE_INFINITY;
      const toMs = beforeEnd ? Date.parse(beforeEnd) : Number.POSITIVE_INFINITY;

      const inWindow = calcom.bookings.filter((item) => {
        const startMs = typeof item.start === 'string' ? Date.parse(item.start) : Number.NaN;
        const endMs = typeof item.end === 'string' ? Date.parse(item.end) : Number.NaN;
        if (Number.isNaN(startMs) || Number.isNaN(endMs)) return true;
        return startMs >= fromMs && endMs <= toMs;
      });

      const offset = cursor ? Number.parseInt(cursor, 10) : 0;
      const slice = inWindow.slice(offset, offset + calcom.pageSize);
      const nextOffset = offset + slice.length;
      const hasMore = nextOffset < inWindow.length;

      return json(200, {
        status: 'success',
        data: slice,
        pagination: {
          nextCursor: hasMore ? String(nextOffset) : null,
          hasMore,
        },
      });
    },
  });

  return calcom;
}

export const calcomReader = (calcom: FakeCalcom, over: Partial<CalcomReaderOptions> = {}) =>
  createCalcomReader({
    settings: { baseUrl: calcom.baseUrl === CALCOM_DEFAULT_BASE_URL ? undefined : calcom.baseUrl },
    apiKey: async () => Secret.of(calcom.apiKey),
    fetchImpl: calcom.fetchImpl,
    ...over,
  });
