// The conversation event stream: `GET /api/v1/events/stream?slug=<slug>[&session=<id>]` read with
// `@microsoft/fetch-event-source`, a fetch-based reader, so the bearer travels in the
// `Authorization` header (an `EventSource` cannot send one). Frames are `id: <seq>`,
// `event: <type>`, `data: { data, untrusted, at, sessionId }` (`meetingId` in place of `sessionId` on a
// `meeting.state`); `event: reset` means the consumer fell
// behind, so the stream reconnects at once with `Last-Event-ID` set to the highest `seq` it holds.
//
// `createEventStore` keeps what arrived: one entry per `seq`, in `seq` order, whatever order and
// however often the frames came. `useEvents` reads it from React through `useSyncExternalStore`.
import { fetchEventSource } from '@microsoft/fetch-event-source';
import { useSyncExternalStore } from 'react';
import type { Untrusted } from './operations';
import type { Session } from './session';

export interface StreamEvent {
  seq: number;
  type: string;
  /** Empty on a `meeting.state`, which has a `meetingId`. */
  sessionId: string;
  meetingId?: string;
  at: string;
  /** Ids, enums and counters only (trusted). */
  data: Record<string, unknown>;
  /** Every piece of free text, shown only through `UntrustedText`. */
  untrusted: Untrusted;
  /** The channel the session runs on (ids only), when the frame carries it. */
  channel?: { id: string; kind: string };
  /** `false` after a recording stop: shown live, never written with the call. */
  stored?: boolean;
}

export interface EventStreamOptions {
  slug: string;
  /** Narrow the stream to one conversation session. */
  session?: string;
  /** Resume after this `seq` (sent as `Last-Event-ID`); omit to start with what the journal holds. */
  lastSeq?: number;
  onEvent(event: StreamEvent): void;
  /** Called when the server sends `reset`, before the stream reconnects. */
  onReset?(): void;
  auth: Session;
  onUnauthorized?(): void;
  base?: string;
  fetch?: typeof fetch;
  /** Milliseconds before reconnecting after the connection drops; each refusal in a row doubles it, up to a minute. */
  retryMs?: number;
}

export interface EventStreamHandle {
  close(): void;
}

const LAST_EVENT_ID = 'last-event-id';
const MAX_RETRY_MS = 60_000;

class Fatal extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseFrame(id: string, type: string, payload: string): StreamEvent | null {
  const seq = Number(id);
  if (!Number.isSafeInteger(seq) || seq < 0 || !type) return null;
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isObject(body)) return null;
  const event: StreamEvent = {
    seq,
    type,
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
    at: typeof body.at === 'string' ? body.at : '',
    data: isObject(body.data) ? body.data : {},
    untrusted: isObject(body.untrusted) ? (body.untrusted as Untrusted) : {},
  };
  if (typeof body.meetingId === 'string') event.meetingId = body.meetingId;
  const channel = body.channel;
  if (isObject(channel) && typeof channel.id === 'string' && typeof channel.kind === 'string') {
    event.channel = { id: channel.id, kind: channel.kind };
  }
  if (body.stored === false) event.stored = false;
  return event;
}

export function openEventStream(options: EventStreamOptions): EventStreamHandle {
  const params = new URLSearchParams({ slug: options.slug });
  if (options.session) params.set('session', options.session);
  const url = `${options.base ?? ''}/api/v1/events/stream?${params.toString()}`;
  const retryMs = options.retryMs ?? 2000;

  let lastSeq = options.lastSeq;
  let closed = false;
  let refused = 0;
  let controller: AbortController | null = null;

  function connect() {
    if (closed) return;
    const token = options.auth.token();
    if (!token) {
      options.onUnauthorized?.();
      return;
    }
    const current = new AbortController();
    controller = current;
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (lastSeq !== undefined) headers[LAST_EVENT_ID] = String(lastSeq);
    let reset = false;

    void fetchEventSource(url, {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: current.signal,
      openWhenHidden: true,
      fetch: options.fetch,
      async onopen(response) {
        if (response.status === 401) {
          options.auth.clear();
          options.onUnauthorized?.();
          throw new Fatal('unauthorized');
        }
        if (!response.ok) {
          refused += 1;
          throw new Error(`stream answered ${response.status}`);
        }
        refused = 0;
      },
      onmessage(message) {
        if (message.event === 'reset') {
          reset = true;
          options.onReset?.();
          current.abort();
          return;
        }
        const event = parseFrame(message.id, message.event, message.data);
        if (!event) return;
        if (lastSeq === undefined || event.seq > lastSeq) lastSeq = event.seq;
        options.onEvent(event);
      },
      onclose() {
        // The server ended the stream; treat it like a dropped connection and resume.
        throw new Error('stream closed');
      },
      onerror(error) {
        if (error instanceof Fatal) throw error;
        return Math.min(retryMs * 2 ** Math.max(0, refused - 1), Math.max(retryMs, MAX_RETRY_MS));
      },
    })
      .catch(() => {
        // Fatal: signed out. Nothing to retry.
      })
      .finally(() => {
        if (reset && !closed && controller === current) connect();
      });
  }

  connect();
  return {
    close() {
      closed = true;
      controller?.abort();
    },
  };
}

export interface EventStore {
  add(event: StreamEvent): void;
  /** Events in `seq` order, each once. The same array until something changes. */
  snapshot(): readonly StreamEvent[];
  lastSeq(): number | undefined;
  clear(): void;
  subscribe(listener: () => void): () => void;
}

export function createEventStore(limit = 2000): EventStore {
  const bySeq = new Map<number, StreamEvent>();
  let view: readonly StreamEvent[] = [];
  const listeners = new Set<() => void>();

  const publish = () => {
    view = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    if (view.length > limit) {
      for (const old of view.slice(0, view.length - limit)) bySeq.delete(old.seq);
      view = view.slice(view.length - limit);
    }
    for (const listener of listeners) listener();
  };

  return {
    add(event) {
      if (bySeq.has(event.seq)) return;
      bySeq.set(event.seq, event);
      publish();
    },
    snapshot: () => view,
    lastSeq: () => view.at(-1)?.seq,
    clear() {
      bySeq.clear();
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useEvents(store: EventStore): readonly StreamEvent[] {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
