// Shared set-up for the event stream tests: a bus and journal on a fake clock, an in-memory sink, a
// bare Fastify instance with the stream route and an injected `authorize`, and an HTTP reader that
// collects frames. Fixtures use placeholder slugs and tokens only.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import {
  createEventStream,
  type EventStreamDeps,
  type EventStreams,
  type EventsStreamRouteDeps,
  registerEventsStreamRoute,
  type StreamAuthorize,
  type StreamPrincipal,
  type StreamSink,
} from '../../src/control/events-stream/index.js';
import {
  type ConversationEventBus,
  createEventBus,
  createLiveJournal,
  type LiveJournal,
  type NewConversationEvent,
} from '../../src/events/index.js';
import { bearerToken } from '../../src/http/auth.js';
import { OPERATION_SCOPES } from '../../src/operations/scopes.js';
import { CHANNEL, fakeClock } from '../support/record-events.js';

export const SLUG = 'studio';
export const OTHER_SLUG = 'annex';
export const SESSION = 'sess-0001';

export const FULL_TOKEN = 'fixture-stream-token-full-0001';
export const READ_TOKEN = 'fixture-stream-token-read-0002';
export const ANNEX_TOKEN = 'fixture-stream-token-annex-0003';

/** The token records the injected `authorize` knows. */
export const RECORDS: Record<string, StreamPrincipal> = {
  [FULL_TOKEN]: { tokenId: 'tok-full', scopes: OPERATION_SCOPES, receptionists: 'all' },
  [READ_TOKEN]: { tokenId: 'tok-read', scopes: ['read'], receptionists: 'all' },
  [ANNEX_TOKEN]: { tokenId: 'tok-annex', scopes: OPERATION_SCOPES, receptionists: [OTHER_SLUG] },
};

/** The header-only authoriser the foundation's `resolveBearer` will provide. */
export const fixtureAuthorize: StreamAuthorize = async (request) => {
  const token = bearerToken(request.headers.authorization);
  return token === undefined ? undefined : RECORDS[token];
};

export const started = (sessionId = SESSION, scopeId = SLUG): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'session.started',
  data: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed', mode: 'screen', controls: [] },
});

export const heard = (turn: number, text?: string, sessionId = SESSION, scopeId = SLUG): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'turn.heard',
  data: { turn, modality: 'text' },
  ...(text === undefined ? {} : { untrusted: { text: { text, source: 'party' as const, truncated: false } } }),
});

export interface Fixture {
  bus: ConversationEventBus;
  journal: LiveJournal;
  streams: EventStreams;
  /** Listeners the streams hold on the bus now (the journal's own `subscribeAll` is not counted). */
  listeners(): number;
}

/** Wraps `subscribe` so a test can see how many stream listeners are still attached. */
function countingBus(bus: ConversationEventBus) {
  let active = 0;
  const wrapped: ConversationEventBus = {
    ...bus,
    subscribe(filter, fn) {
      const off = bus.subscribe(filter, fn);
      active++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        active--;
        off();
      };
    },
  };
  return { bus: wrapped, listeners: () => active };
}

const cleanups: (() => Promise<void> | void)[] = [];
fixtureCleanup(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** A bus, a journal and a stream registry, closed after the test. */
export function fixture(opts: Omit<EventStreamDeps, 'bus' | 'journal'> = {}): Fixture {
  const clock = fakeClock();
  const { bus, listeners } = countingBus(createEventBus({ clock }));
  const journal = createLiveJournal(bus, { maxEventsPerSession: 500, graceMs: 60_000, clock });
  const streams = createEventStream({ bus, journal, ...opts });
  cleanups.push(() => {
    streams.dispose();
    journal.close();
  });
  return { bus, journal, streams, listeners };
}

/** A sink that keeps what it is given; `pending` is what the fake client has not read. */
export function memorySink(): StreamSink & { chunks: string[]; closed: boolean; pending: number; text(): string } {
  const sink = {
    chunks: [] as string[],
    closed: false,
    pending: 0,
    write(chunk: string) {
      sink.chunks.push(chunk);
    },
    pendingBytes: () => sink.pending,
    close() {
      sink.closed = true;
    },
    text: () => sink.chunks.join(''),
  };
  return sink;
}

/** One parsed SSE block: its fields, or the comment it carries. */
export interface ParsedFrame {
  id?: string;
  event?: string;
  data: string[];
  comment?: string;
}

export function parseFrames(text: string): ParsedFrame[] {
  return text
    .split('\n\n')
    .filter((block) => block !== '')
    .map((block) => {
      const frame: ParsedFrame = { data: [] };
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) frame.comment = line.slice(1).trim();
        else if (line.startsWith('id: ')) frame.id = line.slice(4);
        else if (line.startsWith('event: ')) frame.event = line.slice(7);
        else if (line.startsWith('data: ')) frame.data.push(line.slice(6));
      }
      return frame;
    });
}

/** A bare Fastify instance with only the stream route, listening on an ephemeral loopback port. */
export async function streamServer(
  f: Fixture,
  authorize: StreamAuthorize = fixtureAuthorize,
  more: Partial<EventsStreamRouteDeps> = {},
) {
  const app: FastifyInstance = Fastify({ logger: false });
  registerEventsStreamRoute(app, { streams: f.streams, authorize, ...more });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const { port } = app.server.address() as AddressInfo;
  return { app, port };
}

export interface Reader {
  response: IncomingMessage;
  text(): string;
  frames(): ParsedFrame[];
  /** Resolves once the body holds `n` frames with an id. */
  waitForFrames(n: number): Promise<ParsedFrame[]>;
  /** Resolves when the server ends the response. */
  ended: Promise<void>;
  close(): void;
}

/** Opens the stream over real HTTP and collects the body. */
export function openStream(port: number, path: string, headers: Record<string, string> = {}): Promise<Reader> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers }, (response) => {
      let body = '';
      const waiters: (() => void)[] = [];
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
        for (const w of waiters.splice(0)) w();
      });
      const ended = new Promise<void>((done) => {
        response.on('end', () => done());
        response.on('close', () => done());
      });
      const frames = () => parseFrames(body);
      const reader: Reader = {
        response,
        text: () => body,
        frames,
        ended,
        waitForFrames(n) {
          return new Promise((done, fail) => {
            const timer = setTimeout(() => fail(new Error(`timed out waiting for ${n} frames: ${body}`)), 5_000);
            const check = () => {
              const withId = frames().filter((f) => f.id !== undefined);
              if (withId.length >= n) {
                clearTimeout(timer);
                done(withId);
              } else waiters.push(check);
            };
            check();
          });
        },
        close: () => {
          req.destroy();
        },
      };
      cleanups.push(() => {
        req.destroy();
      });
      resolve(reader);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Waits until `predicate` holds, checking on each turn of the event loop. */
export async function until(predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setImmediate(r));
  }
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
export const streamPath = (slug = SLUG, session?: string) =>
  `/api/v1/events/stream?slug=${slug}${session === undefined ? '' : `&session=${session}`}`;
