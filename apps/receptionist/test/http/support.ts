// Shared set-up for the listener tests: a logger whose lines the test can read, servers that are
// closed after each test, and fixture tokens that look like no real provider's.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import { createEventStream, type EventStreams } from '../../src/control/events-stream/index.js';
import { createEventBus, createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/index.js';
import { createOperatorServer } from '../../src/http/operator.js';
import type { StatusEntry } from '../../src/http/routes/status.js';
import { createLogger, type Logger } from '../../src/log/logger.js';

export const TOKEN = 'fixture-operator-token-one-0001';
export const OTHER_TOKEN = 'fixture-operator-token-two-0002';

export const RECEPTIONISTS: StatusEntry[] = [
  { slug: 'studio', brand: 'Example Studio', state: 'ready' },
  { slug: 'annex', brand: 'Example Annex', state: 'blocked', reason: 'migration failed' },
];

const open: FastifyInstance[] = [];
fixtureCleanup(async () => {
  for (const server of open.splice(0)) await server.close();
});

/** Closes `server` after the current test. */
export function track<T extends FastifyInstance | undefined>(server: T): T {
  if (server !== undefined) open.push(server);
  return server;
}

/** The application logger writing into an array, one string per line. */
export function captureLogger(): { log: Logger; lines: string[]; text(): string } {
  const lines: string[] = [];
  const log = createLogger({
    destination: new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    }),
  });
  return { log, lines, text: () => lines.join('') };
}

/**
 * A plain pino logger with the standard serializers, which print a request's whole URL and every
 * header when handed one. A listener that stays silent about the token under this logger does so
 * by what it logs, not by what the application logger happens to redact.
 */
export function captureRawLogger(): { log: Logger; lines: string[]; text(): string } {
  const lines: string[] = [];
  const log = pino(
    { level: 'trace', serializers: pino.stdSerializers },
    new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    }),
  );
  return { log, lines, text: () => lines.join('') };
}

/** A stream registry over its own bus and journal, as `main.ts` builds one. */
export function eventStreams(): EventStreams & { close(): void } {
  const bus = createEventBus({ clock: { now: () => Date.now() } });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock: { now: () => Date.now() } });
  const streams = createEventStream({ bus, journal });
  return {
    ...streams,
    close() {
      streams.dispose();
      journal.close();
    },
  };
}

/** An operator listener with the status and event stream routes, checked against `TOKEN` unless told otherwise. */
export function operatorServer(
  opts: { log?: Logger; readToken?: () => Promise<string>; listReceptionists?: () => Promise<StatusEntry[]> } = {},
): FastifyInstance {
  const streams = eventStreams();
  const server = createOperatorServer({
    version: '9.9.9-test',
    host: '127.0.0.1',
    port: 0,
    logger: opts.log ?? captureLogger().log,
    api: {
      readToken: opts.readToken ?? (async () => TOKEN),
      listReceptionists: opts.listReceptionists ?? (async () => RECEPTIONISTS),
    },
    events: { streams },
  });
  server.addHook('onClose', async () => streams.close());
  return track(server);
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
