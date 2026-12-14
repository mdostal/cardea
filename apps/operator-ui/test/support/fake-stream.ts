// Fakes for the event stream.
//
// `createFakeStreamServer` is a `fetch` that answers `GET /api/v1/events/stream` with scripted
// Server-Sent Events, one script per connection, and records each request's headers, so tests drive
// the real `openEventStream` (and `@microsoft/fetch-event-source`) with no network.
//
// `createFakeOpenStream` replaces `openEventStream` for screen tests: it hands back the `onEvent`
// callbacks so a test can push events directly.
import type { EventStreamHandle, StreamEvent } from '../../src/api/events';
import type { OpenStream } from '../../src/app/services';

export type Frame = StreamEvent | { reset: true } | { comment: string };

export function encodeFrame(frame: Frame): string {
  if ('reset' in frame) return 'event: reset\ndata: {}\n\n';
  if ('comment' in frame) return `: ${frame.comment}\n\n`;
  const { seq, type, data, untrusted, at, sessionId, meetingId, channel, stored } = frame;
  // As the server sends it: a meeting state names its meeting and no session.
  const of = meetingId === undefined ? { sessionId } : { meetingId };
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ data, untrusted, at, ...of, channel, stored })}\n\n`;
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
  open(): number;
}

export function createFakeOpenStream(): FakeOpenStream {
  const subscribers = new Set<(event: StreamEvent) => void>();
  return {
    openStream(options): EventStreamHandle {
      const deliver = (event: StreamEvent) => options.onEvent(event);
      subscribers.add(deliver);
      return { close: () => subscribers.delete(deliver) };
    },
    push(event) {
      for (const deliver of subscribers) deliver(event);
    },
    open: () => subscribers.size,
  };
}
