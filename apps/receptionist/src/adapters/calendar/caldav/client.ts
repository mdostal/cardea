// The requests `calendar.caldav` makes (J3.53, J3.54, J3.56). The only file that imports `tsdav`
// (J3.58), which writes the DAV requests and reads the answers. The order of the requests, the limits
// and the credentials are ours: `tsdav` is handed a fetch that
//
//   - asks nothing of any host but the server's own, and follows no redirect away from it;
//   - adds the user name and password itself, so the client package never holds them;
//   - stops at the feed adapter's time limit and size cap;
//   - turns every refusal into a fixed reason. What a server wrote is never in an error.
//
// Its account helpers are not used: they swallow errors, follow addresses on their own and make one
// more request for every calendar of the account.
import type { Secret } from '@cardea/conversation';
import { calendarQuery, propfind } from 'tsdav';
import {
  type CalendarErrorReason,
  type CalendarOption,
  CalendarReadError,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { type FetchLike, fetchIcsFeed } from '../ics-feed/index.js';

export interface CaldavAccount {
  server: URL;
  username: Secret;
  password: Secret;
}

export interface CaldavLimits {
  timeoutMs?: number;
  maxBytes?: number;
  /** Test seam: custom fetch implementation. */
  fetchImpl?: FetchLike;
}

/** A list longer than this is cut: nobody picks from it at a prompt. */
const MAX_CALENDARS = 50;
const MAX_NAME_LENGTH = 80;

/**
 * The end of a whole answer. The package reads one that breaks off as if it ended there, and a calendar
 * cut short would look like one whose meetings were cancelled.
 */
const WHOLE_ANSWER = /(<\/(?:[\w.-]+:)?multistatus\s*>|<(?:[\w.-]+:)?multistatus\b[^<>]*\/>)\s*$/;

type DavAnswer = Awaited<ReturnType<typeof propfind>>[number];

function statusReason(status: number): CalendarErrorReason {
  return status === 401 || status === 403 ? 'unauthorised' : 'provider_error';
}

/** The fetch `tsdav` is given. `failed` keeps the reason, since the package wraps what it catches. */
function boundedFetch(account: CaldavAccount, limits: CaldavLimits, signal: AbortSignal) {
  const credentials = `${account.username.reveal()}:${account.password.reveal()}`;
  const authorization = `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`;
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.protocol !== 'https:') throw new CalendarReadError('insecure_url');
    if (url.host !== account.server.host) throw new CalendarReadError('redirect_blocked');
    const asked = new Headers(init?.headers);
    const answer = await fetchIcsFeed(url, {
      ...limits,
      signal,
      statusReason,
      request: {
        method: init?.method ?? 'PROPFIND',
        headers: {
          accept: 'application/xml, text/xml',
          'content-type': asked.get('content-type') ?? 'application/xml; charset=utf-8',
          depth: asked.get('depth') ?? '0',
          authorization,
        },
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      },
    });
    // Half an XML document says nothing that can be relied on.
    if (answer.truncated) throw new CalendarReadError('size_cap');
    // A server that speaks CalDAV answers these requests with 207; a 200 is a page of something else.
    if (answer.status !== 207 || !WHOLE_ANSWER.test(answer.text)) throw new CalendarReadError('provider_error');
    return new Response(answer.text, { status: 207, headers: { 'content-type': 'application/xml' } });
  };
}

/** Runs one request. Whatever the package throws is ours already or becomes `provider_error`. */
async function ask<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    throw error instanceof CalendarReadError ? error : new CalendarReadError('provider_error');
  }
}

/** The text of one property, whichever way the server wrote it. */
function text(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value !== 'object' || value === null) return undefined;
  const { _cdata, _text } = value as { _cdata?: unknown; _text?: unknown };
  return text(_cdata ?? _text);
}

/** The first address in a property that holds `href` elements, made absolute. */
function hrefIn(property: unknown, base: URL): URL | undefined {
  const { href } = (property ?? {}) as { href?: unknown };
  const given = text(Array.isArray(href) ? href[0] : href)?.trim();
  return given ? absolute(given, base) : undefined;
}

function absolute(href: string, base: URL): URL | undefined {
  try {
    return new URL(href, base);
  } catch {
    return undefined;
  }
}

/** The answers that are part of a DAV multistatus; anything else is not a CalDAV server talking. */
function multistatus(answers: readonly DavAnswer[]): readonly DavAnswer[] {
  const raw = answers[0]?.raw as { multistatus?: unknown } | undefined;
  if (raw === undefined || typeof raw !== 'object' || raw.multistatus === undefined) {
    throw new CalendarReadError('provider_error');
  }
  return answers;
}

function readsEvents(answer: DavAnswer): boolean {
  if (!Object.hasOwn(answer.props?.resourcetype ?? {}, 'calendar')) return false;
  const given = (answer.props?.supportedCalendarComponentSet as { comp?: unknown } | undefined)?.comp;
  const components = (Array.isArray(given) ? given : given === undefined ? [] : [given]) as {
    _attributes?: { name?: string };
  }[];
  // A server that does not say what a calendar holds is taken to keep events in it.
  return components.length === 0 || components.some((one) => one?._attributes?.name?.toUpperCase() === 'VEVENT');
}

/** A calendar's name as one short line; the server wrote it. */
function nameOf(answer: DavAnswer): string {
  const name = (text(answer.props?.displayname) ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
  return name === '' ? 'Calendar without a name' : [...name].slice(0, MAX_NAME_LENGTH).join('');
}

const CALENDAR_PROPS = {
  'd:displayname': {},
  'd:resourcetype': {},
  'c:supported-calendar-component-set': {},
};

/**
 * The calendars of the account that hold events: from the address given, the server's well-known
 * address or its root to the account's own page, from there to the place its calendars are in, and
 * then the list of them.
 */
export async function listCaldavCalendars(
  account: CaldavAccount,
  limits: CaldavLimits,
  signal: AbortSignal,
): Promise<CalendarOption[]> {
  const fetch = boundedFetch(account, limits, signal);
  const find = async (url: URL, depth: '0' | '1', props: Record<string, object>) =>
    multistatus(await ask(() => propfind({ url: url.href, depth, props, fetch })));

  const { principal, at } = await findPrincipal(account.server, (url) =>
    find(url, '0', { 'd:current-user-principal': {} }),
  );
  if (principal === undefined) throw new CalendarReadError('provider_error');
  const [own] = await find(principal, '0', { 'c:calendar-home-set': {} });
  const home = hrefIn(own?.props?.calendarHomeSet, principal);
  if (home === undefined) throw new CalendarReadError('provider_error');

  const options = new Map<string, string>();
  for (const answer of await find(home, '1', CALENDAR_PROPS)) {
    const url = answer.href === undefined ? undefined : absolute(answer.href, at);
    // One on another host could not be read with these credentials, so it is not offered.
    if (url === undefined || url.host !== account.server.host || url.protocol !== 'https:') continue;
    if (readsEvents(answer) && options.size < MAX_CALENDARS) options.set(url.href, nameOf(answer));
  }
  return [...options].map(([id, name]) => ({ id, name }));
}

/** Asks each place a server may answer at who the account is. A refused password ends it at once. */
async function findPrincipal(
  server: URL,
  askWho: (url: URL) => Promise<readonly DavAnswer[]>,
): Promise<{ principal: URL | undefined; at: URL }> {
  const places = [...new Set([server.href, new URL('/.well-known/caldav', server).href, new URL('/', server).href])];
  let first: CalendarReadError | undefined;
  for (const place of places.map((href) => new URL(href))) {
    try {
      const [answer] = await askWho(place);
      const principal = hrefIn(answer?.props?.currentUserPrincipal, place);
      if (principal !== undefined) return { principal, at: place };
    } catch (error) {
      if (!(error instanceof CalendarReadError)) throw error;
      // The next place may still answer when this one is not a DAV address or leads elsewhere.
      if (error.reason !== 'provider_error' && error.reason !== 'redirect_blocked') throw error;
      first ??= error;
    }
  }
  throw first ?? new CalendarReadError('provider_error');
}

/** The iCalendar text of every entry of one calendar that touches the window; `undefined` for one sent without it. */
export async function readCaldavCalendar(
  account: CaldavAccount,
  calendar: URL,
  window: CalendarWindow,
  limits: CaldavLimits,
  signal: AbortSignal,
): Promise<(string | undefined)[]> {
  const answers = await ask(() =>
    calendarQuery({
      url: calendar.href,
      depth: '1',
      props: { 'd:getetag': {}, 'c:calendar-data': {} },
      filters: {
        'comp-filter': {
          _attributes: { name: 'VCALENDAR' },
          'comp-filter': {
            _attributes: { name: 'VEVENT' },
            'time-range': { _attributes: { start: stamp(window.from), end: stamp(window.to) } },
          },
        },
      },
      fetch: boundedFetch(account, limits, signal),
    }),
  );
  return answers.map((answer) => text(answer.props?.calendarData));
}

/** An instant as CalDAV writes one: `20261214T000000Z`. */
function stamp(instant: string): string {
  return `${new Date(instant).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}
