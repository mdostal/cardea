// Fake loopback calendar server for calendar conformance and adapter tests (j3-calendar-contract-ics).
//
// Serves iCalendar fixtures on 127.0.0.1 and can be told to be slow, large, broken or redirecting.
// Provides a `fetchImpl` that tunnels `https://127.0.0.1:<port>/...` to the loopback HTTP listener
// so production HTTPS-only validation stays strict without self-signed cert boilerplate.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';

export interface FakeCalendarBehavior {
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
  let requests = 0;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    requests++;
    const current = { ...behavior };

    const respond = () => {
      if (res.destroyed || req.destroyed) return;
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
      req.once('close', () => clearTimeout(timer));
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
      return requests;
    },
    fetchImpl,
    setBehavior(next) {
      behavior = { ...next };
    },
    resetCount() {
      requests = 0;
    },
    async close() {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
