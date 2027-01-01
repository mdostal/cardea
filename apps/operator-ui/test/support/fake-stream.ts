// Fakes for the event stream.
//
// `createFakeStreamServer` is a `fetch` that answers `GET /api/v1/events/stream` with scripted
// Server-Sent Events, one script per connection, and records each request's headers, so tests drive
// the real `openEventStream` (and `@microsoft/fetch-event-source`) with no network.
//
// `createFakeOpenStream` replaces `openEventStream` for screen tests: it hands back the `onEvent`
// callbacks so a test can push events directly. As on the real stream, an event belongs to one receptionist
// (`front-desk` unless it says otherwise) and reaches the screens listening to that one or to everybody.
import type { EventStreamHandle, StreamEvent } from '../../src/api/events';
import type { OpenStream } from '../../src/app/services';

export type Frame =
  | (StreamEvent & { /** The whole id, on a stream of all receptionists. */ id?: string })
  | { reset: true }
  | { comment: string }
  | { event: string; data: unknown };

export function encodeFrame(frame: Frame): string {
  if ('reset' in frame) return 'event: reset\ndata: {}\n\n';
  if ('comment' in frame) return `: ${frame.comment}\n\n`;
  if ('event' in frame) return `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
  const { id, seq, type, data, untrusted, at, sessionId, meetingId, channel, stored } = frame;
  // As the server sends it: a meeting state names its meeting and no session.
  const of = meetingId === undefined ? { sessionId } : { meetingId };
  return `id: ${id ?? seq}\nevent: ${type}\ndata: ${JSON.stringify({ data, untrusted, at, ...of, channel, stored })}\n\n`;
}

export interface StreamRequest {
  url: string;
  headers: Record<string, string>;
}

export interface FakeStreamServer {
  fetch: typeof fetch;
  requests: StreamRequest[];
  /** Resolves when `count` connections have been made. */
  connections(count: number): Promise<void>;
}

/**
 * Each entry of `scripts` is what one connection receives; the connection then stays open (as a
 * real stream does) unless `close` is true. Connections beyond the scripts get an open, empty stream.
 */
export function createFakeStreamServer(
  scripts: readonly { frames: readonly Frame[]; status?: number; close?: boolean }[],
): FakeStreamServer {
  const requests: StreamRequest[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    requests.push({ url: String(input), headers });
    for (const waiter of waiters.filter((w) => requests.length >= w.count)) waiter.resolve();

    const script = scripts[requests.length - 1] ?? { frames: [] };
    const status = script.status ?? 200;
    if (status !== 200) return new Response(null, { status });
    const encoder = new TextEncoder();
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of script.frames) controller.enqueue(encoder.encode(encodeFrame(frame)));
        if (script.close) controller.close();
        signal?.addEventListener('abort', () => {
          try {
            controller.error(new DOMException('aborted', 'AbortError'));
          } catch {
            // already closed
          }
        });
      },
    });
    return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;

  return {
    fetch: fakeFetch,
    requests,
    connections(count) {
      if (requests.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}

export interface FakeOpenStream {
  openStream: OpenStream;
  /** Delivers an event to every open stream. */
  push(event: StreamEvent): void;
  /** Says what goes on now, as after a new connection; `restart` for one to a service that started again. */
  live(now: Record<string, readonly string[]>): void;
  restart(): void;
  open(): number;
}

const USUAL = 'front-desk';

export function createFakeOpenStream(): FakeOpenStream {
  const subscribers = new Set<Parameters<OpenStream>[0]>();
  return {
    openStream(options): EventStreamHandle {
      subscribers.add(options);
      return { close: () => subscribers.delete(options) };
    },
    push(event) {
      const receptionist = event.receptionist ?? USUAL;
      for (const one of [...subscribers])
        if (event.receptionist === undefined || one.slug === undefined || one.slug === receptionist)
          one.onEvent({ ...event, receptionist });
    },
    live(now) {
      const goingOn = new Map(Object.entries(now).map(([who, ids]) => [who, new Set(ids)]));
      for (const one of [...subscribers]) one.onLive?.(goingOn);
    },
    restart() {
      for (const one of [...subscribers]) one.onRestart?.();
    },
    open: () => subscribers.size,
  };
}
