// Fake loopback calendar server for calendar conformance and adapter tests (j3-calendar-contract-ics).
//
// Serves iCalendar fixtures on 127.0.0.1 and can be told to be slow, large, broken or redirecting.
// With `caldavAccount` it answers as a CalDAV server with one account instead (j3-calendar-caldav).
// Provides a `fetchImpl` that tunnels `https://127.0.0.1:<port>/...` to the loopback HTTP listener
// so production HTTPS-only validation stays strict without self-signed cert boilerplate.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';

export interface FakeCalendarRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  depth: string | undefined;
  body: string;
}

export interface FakeCalendarBehavior {
  /** Answers by what was asked; what it returns is added to the rest of the behavior. */
  answer?(request: FakeCalendarRequest): FakeCalendarBehavior;
  /** Raw ICS body to serve (default: empty valid VCALENDAR). */
  body?: string;
  /** HTTP status code (default: 200). */
  status?: number;
  /** Content-Type header (default: text/calendar; charset=utf-8). */
  contentType?: string;
  /** Delay in milliseconds before sending headers/body. */
  delayMs?: number;
  /** Redirect Location header (used with 301/302/307/308). */
  redirectTo?: string;
  /** If set, streams chunks totalling at least this many bytes. */
  streamBytes?: { prefix?: string; totalBytes: number; chunkSize?: number };
}

export interface FakeCalendarServer {
  /** Loopback HTTPS URL for this server (works with `fetchImpl` and `allowPrivate: true`). */
  readonly url: string;
  /** Plain HTTP URL for testing `insecure_url` refusal. */
  readonly httpUrl: string;
  readonly port: number;
  /** Number of HTTP requests received by the server. */
  readonly requestCount: number;
  /** What was asked since the last `resetCount`. */
  readonly requests: readonly FakeCalendarRequest[];
  /** Fetch function that routes `https://127.0.0.1:<port>` to this loopback server. */
  readonly fetchImpl: FetchLike;
  /** Updates the server's response behavior. */
  setBehavior(behavior: FakeCalendarBehavior): void;
  /** Resets the request counter. */
  resetCount(): void;
  /** Shuts down the loopback server. */
  close(): Promise<void>;
}

const EMPTY_ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//Fake Calendar//EN', 'END:VCALENDAR', ''].join(
  '\r\n',
);

export function buildIcs(vevents: readonly string[], vtimezones: readonly string[] = []): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//Fake Calendar//EN',
    ...vtimezones,
    ...vevents,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export async function startFakeCalendarServer(initial: FakeCalendarBehavior = {}): Promise<FakeCalendarServer> {
  let behavior: FakeCalendarBehavior = { ...initial };
  let requests: FakeCalendarRequest[] = [];

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // A slow fixture setup between polls can race the idle timeout on a reused socket.
    res.setHeader('Connection', 'close');
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk as Buffer);
    const asked: FakeCalendarRequest = {
      method: req.method ?? '',
      path: req.url ?? '',
      authorization: req.headers.authorization,
      depth: req.headers.depth as string | undefined,
      body: Buffer.concat(body).toString('utf8'),
    };
    requests.push(asked);
    const current = { ...behavior, ...behavior.answer?.(asked) };

    const respond = () => {
      if (res.destroyed) return;
      if (current.redirectTo) {
        res.writeHead(current.status ?? 302, { Location: current.redirectTo });
        res.end();
        return;
      }
      const status = current.status ?? 200;
      const contentType = current.contentType ?? 'text/calendar; charset=utf-8';
      res.writeHead(status, { 'Content-Type': contentType });

      if (current.streamBytes) {
        const { prefix = '', totalBytes, chunkSize = 16 * 1024 } = current.streamBytes;
        let sent = 0;
        if (prefix) {
          res.write(prefix);
          sent += Buffer.byteLength(prefix, 'utf8');
        }
        const padChunk = Buffer.alloc(chunkSize, 'X');
        const pump = () => {
          while (sent < totalBytes && !res.destroyed) {
            const remaining = totalBytes - sent;
            const slice = remaining < chunkSize ? padChunk.subarray(0, remaining) : padChunk;
            sent += slice.byteLength;
            if (!res.write(slice)) {
              res.once('drain', pump);
              return;
            }
          }
          if (!res.destroyed) res.end();
        };
        pump();
        return;
      }

      res.end(current.body ?? EMPTY_ICS);
    };

    if (current.delayMs && current.delayMs > 0) {
      const timer = setTimeout(respond, current.delayMs);
      res.once('close', () => clearTimeout(timer));
    } else {
      respond();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind fake calendar server');
  }
  const port = address.port;
  const httpsPrefix = `https://127.0.0.1:${port}`;
  const httpPrefix = `http://127.0.0.1:${port}`;

  const fetchImpl: FetchLike = (input, init) => {
    const raw = typeof input === 'string' ? input : input.toString();
    const mapped = raw.startsWith(httpsPrefix) ? `${httpPrefix}${raw.slice(httpsPrefix.length)}` : raw;
    return globalThis.fetch(mapped, init);
  };

  return {
    url: `${httpsPrefix}/calendar.ics`,
    httpUrl: `${httpPrefix}/calendar.ics`,
    port,
    get requestCount() {
      return requests.length;
    },
    get requests() {
      return requests;
    },
    fetchImpl,
    setBehavior(next) {
      behavior = { ...next };
    },
    resetCount() {
      requests = [];
    },
    async close() {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

export interface FakeCaldavCalendar {
  name: string;
  /** The last part of its address. */
  id: string;
  /** Each entry is one resource: the VEVENTs of one uid. */
  entries?: readonly string[];
  /** What it holds; events when not given. */
  component?: 'VEVENT' | 'VTODO';
}

export interface FakeCaldavAccount {
  username: string;
  password: string;
  calendars: readonly FakeCaldavCalendar[];
}

const xmlText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The address of one calendar of the account, as the server writes it: it holds the user name. */
export const caldavPath = ({ username }: Pick<FakeCaldavAccount, 'username'>, id: string): string =>
  `/dav/calendars/${username}/${id}/`;

/**
 * A CalDAV server with one account. Its DAV address is found through `/.well-known/caldav`, as many
 * servers do it. It returns every entry of a calendar whatever window is asked for, so that a reader
 * has to look for itself; `requests` shows the window it named.
 */
export function caldavAccount(account: FakeCaldavAccount): FakeCalendarBehavior {
  const credentials = `Basic ${Buffer.from(`${account.username}:${account.password}`).toString('base64')}`;
  const principal = `/dav/principals/${account.username}/`;
  const home = `/dav/calendars/${account.username}/`;
  const answer = (responses: readonly (readonly [path: string, prop: string])[]): FakeCalendarBehavior => ({
    status: 207,
    contentType: 'application/xml; charset=utf-8',
    body: [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">',
      ...responses.map(
        ([path, prop]) =>
          `<d:response><d:href>${path}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      ),
      '</d:multistatus>',
    ].join('\n'),
  });
  return {
    answer({ method, path, authorization }) {
      if (path === '/.well-known/caldav') return { status: 301, redirectTo: '/dav/' };
      if (!path.startsWith('/dav/')) return { status: 405, body: 'Method Not Allowed', contentType: 'text/plain' };
      if (authorization !== credentials) {
        return { status: 401, body: `no account ${authorization}`, contentType: 'text/html' };
      }
      if (method === 'PROPFIND' && path === '/dav/') {
        return answer([[path, `<d:current-user-principal><d:href>${principal}</d:href></d:current-user-principal>`]]);
      }
      if (method === 'PROPFIND' && path === principal) {
        return answer([[path, `<cal:calendar-home-set><d:href>${home}</d:href></cal:calendar-home-set>`]]);
      }
      if (method === 'PROPFIND' && path === home) {
        return answer([
          [home, '<d:resourcetype><d:collection/></d:resourcetype>'],
          ...account.calendars.map(
            ({ id, name, component = 'VEVENT' }) =>
              [
                caldavPath(account, id),
                `<d:displayname>${xmlText(name)}</d:displayname><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><cal:supported-calendar-component-set><cal:comp name="${component}"/></cal:supported-calendar-component-set>`,
              ] as const,
          ),
        ]);
      }
      const calendar = account.calendars.find(({ id }) => path === caldavPath(account, id));
      if (method !== 'REPORT' || calendar === undefined) return { status: 404, body: `nothing at ${path}` };
      return answer(
        (calendar.entries ?? []).map(
          (entry, index) =>
            [
              `${path}${index + 1}.ics`,
              `<d:getetag>"${index}"</d:getetag><cal:calendar-data>${xmlText(entry)}</cal:calendar-data>`,
            ] as const,
        ),
      );
    },
  };
}
