// The provider behind `calendar.google`, played by the fake calendar server (j3-calendar-google): the
// token address, the events address and, in place of a person, the browser of the grant. It checks what a
// real one would: the client, the code with its verifier, the refresh token, the access token and the
// window. Example domains and invented values only; nothing reaches a network.
import { createHash } from 'node:crypto';
import {
  GOOGLE_CALENDAR_LIST_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_CLIENT_FIELD,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_CONCIERGE_SCOPE,
  GOOGLE_FREEBUSY_URL,
  GOOGLE_SCOPE,
  GOOGLE_TOKEN_URL,
  parsePlusTag,
} from '../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/index.js';
import { type FakeCalendarBehavior, type FakeCalendarServer, startFakeCalendarServer } from './fake-calendar.js';

export const CLIENT_ID = '000000000000-example.apps.googleusercontent.com';

export type GoogleItem = Record<string, unknown>;

/** One event as the provider lists it. */
export const googleEvent = (uid: string, start: string, change: GoogleItem = {}): GoogleItem => ({
  kind: 'calendar#event',
  id: uid.split('@')[0],
  iCalUID: uid,
  status: 'confirmed',
  sequence: 0,
  summary: 'Intro sync',
  organizer: { email: 'organiser@example.com' },
  attendees: [{ email: 'desk@example.com', self: true, responseStatus: 'needsAction' }],
  start: { dateTime: start, timeZone: 'UTC' },
  end: { dateTime: new Date(Date.parse(start) + 30 * 60_000).toISOString(), timeZone: 'UTC' },
  eventType: 'default',
  ...change,
});

export interface FakeGoogle {
  server: FakeCalendarServer;
  /** Takes the provider's two addresses to the fake; any other address is an error. */
  fetchImpl: FetchLike;
  clientSecret: string;
  refreshToken: string;
  /** The access tokens it still takes. */
  access: Set<string>;
  /** What it gives out next. */
  nextAccess(): string;
  /** The events of the account's own calendar (`primary`). */
  items: GoogleItem[];
  /**
   * Further calendars of the account by id, each with its events (PANT-3220). An event booked on one of
   * them is stored there, with the private properties it was sent with.
   */
  calendars: Map<string, GoogleItem[]>;
  /** Of those, the ones the account owns; it can only read the others (PANT-4248). */
  owned: Set<string>;
  /**
   * The account's own address. An event booked with a guest at it, or at one of its plus addresses, is
   * also put on `primary` as an invitation, without the private properties, as the provider does.
   */
  account?: string;
  /** What was asked to be written: the calendar and the body, in order. */
  written: { calendar: string; body: GoogleItem }[];
  pageSize: number;
  /** What the token address said yes to, in order: `authorization_code` or `refresh_token`. */
  granted: string[];
  /** Answers in place of the usual one, taken in turn; `undefined` is the usual one. */
  tokenAnswers: (FakeCalendarBehavior | undefined)[];
  pageAnswers: (FakeCalendarBehavior | undefined)[];
  /** What a person in the browser does with the address shown: says yes, and comes back to Cardea. */
  sayYes(address: string, change?: Record<string, string>): Promise<Response>;
  /** The scope of the permission given; the one asked for when not set. */
  scope: string;
  close(): Promise<void>;
}

const json = (status: number, body: unknown): FakeCalendarBehavior => ({
  status,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(body),
});

export async function fakeGoogle(items: GoogleItem[] = []): Promise<FakeGoogle> {
  const server = await startFakeCalendarServer();
  const codes = new Map<string, { challenge: string; redirect: string }>();
  let made = 0;
  let booked = 0;

  const token = (form: URLSearchParams): FakeCalendarBehavior => {
    const refused = json(400, { error: 'invalid_grant', error_description: `no such grant: ${form}` });
    if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== google.clientSecret) {
      return json(401, { error: 'invalid_client', error_description: String(form) });
    }
    const kind = form.get('grant_type') ?? '';
    if (kind === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const proof = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (code === undefined || code.challenge !== proof || code.redirect !== form.get('redirect_uri')) return refused;
    } else if (kind !== 'refresh_token' || form.get('refresh_token') !== google.refreshToken) return refused;
    google.granted.push(kind);
    const access = google.nextAccess();
    google.access.add(access);
    return json(200, {
      access_token: access,
      expires_in: 3599,
      scope: google.scope,
      token_type: 'Bearer',
      ...(kind === 'authorization_code' ? { refresh_token: google.refreshToken } : {}),
    });
  };

  const refusedToken = (authorization: string | undefined): FakeCalendarBehavior | undefined => {
    const held = (authorization ?? '').replace(/^Bearer /, '');
    return google.access.has(held)
      ? undefined
      : json(401, { error: { code: 401, message: `Invalid Credentials ${held}` } });
  };
  const itemsOf = (calendar: string): GoogleItem[] | undefined =>
    calendar === 'primary' ? google.items : google.calendars.get(calendar);
  const timeOf = (time: unknown): number => {
    const { dateTime, date } = time as { dateTime?: string; date?: string };
    return Date.parse(dateTime ?? date ?? '');
  };

  /** events.insert: stored on that calendar, and on `primary` when the account itself is a guest. */
  const insert = (calendar: string, url: URL, body: string): FakeCalendarBehavior => {
    const items = itemsOf(calendar);
    if (items === undefined) return json(404, { error: { code: 404, message: 'no such calendar' } });
    const sent = JSON.parse(body) as GoogleItem;
    google.written.push({ calendar, body: sent });
    booked += 1;
    const meet = url.searchParams.get('conferenceDataVersion') === '1';
    const event: GoogleItem = {
      kind: 'calendar#event',
      id: `booked${booked}`,
      iCalUID: `booked${booked}@calendar.example.com`,
      status: 'confirmed',
      sequence: 0,
      organizer: { email: calendar, self: true },
      eventType: 'default',
      ...sent,
      ...(meet
        ? {
            hangoutLink: 'https://meet.google.com/abc-defg-hij',
            conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] },
          }
        : {}),
    };
    items.push(event);
    const account = google.account;
    const guests = (event.attendees as { email: string }[] | undefined) ?? [];
    const invitesAccount =
      account !== undefined &&
      calendar !== 'primary' &&
      guests.some(({ email }) => email.toLowerCase() === account || parsePlusTag(email, account) !== undefined);
    if (invitesAccount) {
      const { extendedProperties: _private, ...invitation } = event;
      google.items.push({ ...invitation, organizer: { email: calendar } });
    }
    return json(200, event);
  };

  /** freeBusy.query: the busy times of the events on each calendar asked about. */
  const freeBusy = (body: string): FakeCalendarBehavior => {
    const asked = JSON.parse(body) as { timeMin: string; timeMax: string; items: { id: string }[] };
    const [from, to] = [Date.parse(asked.timeMin), Date.parse(asked.timeMax)];
    const calendars = Object.fromEntries(
      asked.items.map(({ id }) => [
        id,
        {
          busy: (itemsOf(id) ?? [])
            .filter((item) => item.status !== 'cancelled' && timeOf(item.end) > from && timeOf(item.start) < to)
            .map((item) => ({
              start: new Date(timeOf(item.start)).toISOString(),
              end: new Date(timeOf(item.end)).toISOString(),
            })),
        },
      ]),
    );
    return json(200, { kind: 'calendar#freeBusy', calendars });
  };

  const events = (url: URL, authorization: string | undefined, calendar = 'primary'): FakeCalendarBehavior => {
    const refused = refusedToken(authorization);
    if (refused !== undefined) return refused;
    const items = itemsOf(calendar);
    if (items === undefined) return json(404, { error: { code: 404, message: 'no such calendar' } });
    const from = Date.parse(url.searchParams.get('timeMin') ?? '');
    const to = Date.parse(url.searchParams.get('timeMax') ?? '');
    const inside = items.filter(({ start, end }) => {
      const [first, last] = [start, end].map((time) => {
        const { dateTime, date } = time as { dateTime?: string; date?: string };
        return Date.parse(dateTime ?? date ?? '');
      }) as [number, number];
      return last > from && first < to;
    });
    const at = Number(url.searchParams.get('pageToken') ?? 0);
    const next = at + google.pageSize;
    return json(200, {
      kind: 'calendar#events',
      items: inside.slice(at, next),
      ...(next < inside.length ? { nextPageToken: String(next) } : {}),
    });
  };

  server.setBehavior({
    answer({ method, path, body, authorization }) {
      const url = new URL(path, 'http://127.0.0.1');
      if (method === 'POST' && url.pathname === '/token') {
        return google.tokenAnswers.shift() ?? token(new URLSearchParams(body));
      }
      if (method === 'GET' && url.pathname === '/calendar/v3/calendars/primary/events') {
        return google.pageAnswers.shift() ?? events(url, authorization);
      }
      const onCalendar = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
      const calendar = onCalendar === null ? undefined : decodeURIComponent(onCalendar[1] as string);
      if (method === 'GET' && calendar !== undefined) return events(url, authorization, calendar);
      if (method === 'POST' && calendar !== undefined) {
        return refusedToken(authorization) ?? insert(calendar, url, body ?? '{}');
      }
      const oneEvent = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(url.pathname);
      if (method === 'DELETE' && oneEvent !== null) {
        const refused = refusedToken(authorization);
        if (refused !== undefined) return refused;
        const items = itemsOf(decodeURIComponent(oneEvent[1] as string));
        const at = items?.findIndex(({ id }) => id === decodeURIComponent(oneEvent[2] as string)) ?? -1;
        if (items === undefined || at === -1) return json(404, { error: { code: 404, message: 'no such event' } });
        items.splice(at, 1);
        return { status: 204, body: '' };
      }
      if (method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
        const refused = refusedToken(authorization);
        if (refused !== undefined) return refused;
        // The permission to read events does not say which calendars there are.
        if (google.scope !== GOOGLE_CONCIERGE_SCOPE) {
          return json(403, { error: { code: 403, message: 'Request had insufficient authentication scopes.' } });
        }
        const ids = [...google.calendars.keys()];
        const at = Number(url.searchParams.get('pageToken') ?? 0);
        const next = at + google.pageSize;
        return json(200, {
          kind: 'calendar#calendarList',
          items: ids.slice(at, next).map((id) => ({
            id,
            summary: `Calendar ${id}`,
            accessRole: google.owned.has(id) ? 'owner' : 'reader',
            ...(id === google.account ? { primary: true } : {}),
          })),
          ...(next < ids.length ? { nextPageToken: String(next) } : {}),
        });
      }
      if (method === 'POST' && url.pathname === '/calendar/v3/freeBusy') {
        return refusedToken(authorization) ?? freeBusy(body ?? '{}');
      }
      return json(404, { error: { code: 404, message: `nothing at ${path}` } });
    },
  });

  const google: FakeGoogle = {
    server,
    fetchImpl: (input, init) => {
      const url = String(input);
      const known = [GOOGLE_CALENDARS_URL, GOOGLE_CALENDAR_LIST_URL].some((address) => url.startsWith(address));
      if (url !== GOOGLE_TOKEN_URL && url !== GOOGLE_FREEBUSY_URL && !known) {
        throw new Error('another address was asked');
      }
      const { pathname, search } = new URL(url);
      return server.fetchImpl(new URL(pathname + search, server.url), init);
    },
    clientSecret: 'example-client-secret',
    refreshToken: 'example-refresh-token',
    access: new Set(),
    nextAccess: () => {
      made += 1;
      return `example-access-token-${made}`;
    },
    items,
    calendars: new Map(),
    owned: new Set(),
    written: [],
    pageSize: 2,
    granted: [],
    tokenAnswers: [],
    pageAnswers: [],
    scope: GOOGLE_SCOPE,
    async sayYes(address, change = {}) {
      const asked = new URL(address).searchParams;
      const code = `example-code-${codes.size + 1}`;
      codes.set(code, {
        challenge: asked.get('code_challenge') ?? '',
        redirect: asked.get('redirect_uri') ?? '',
      });
      const back = new URL(asked.get('redirect_uri') ?? '');
      back.search = new URLSearchParams({
        state: asked.get('state') ?? '',
        code,
        scope: google.scope,
        ...change,
      }).toString();
      return fetch(back);
    },
    close: () => server.close(),
  };
  return google;
}

/** The fields of the wizard step, under their keys in the answers. */
export const googleFields = {
  client: `calendar.google.${GOOGLE_CLIENT_FIELD}`,
  secret: `calendar.google.${GOOGLE_CLIENT_SECRET}`,
};
