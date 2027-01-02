// The conversation event stream: `GET /api/v1/events/stream?slug=<slug>[&session=<id>]` read with
// `@microsoft/fetch-event-source`, a fetch-based reader, so the bearer travels in the
// `Authorization` header (an `EventSource` cannot send one). Frames are `id: <seq>`,
// `event: <type>`, `data: { data, untrusted, at, sessionId }` (`meetingId` in place of `sessionId` on a
// `meeting.state`); `event: reset` means the consumer fell
// behind, so the stream reconnects at once with `Last-Event-ID` set to the highest `seq` it holds.
//
// Without a `slug` it is `?receptionists=all` (PANT-3886): one connection for every receptionist this sign-in may
// reach, decided by the service. Each frame is then `id: <run>:<slug>:<seq>` with a `receptionist`, the reconnect sends
// one position for each, and `event: live` says after each connection who is carried and which sessions go on.
//
// `createEventStore` keeps what arrived: one entry per `seq`, in `seq` order, whatever order and
// however often the frames came. `useEvents` reads it from React through `useSyncExternalStore`.

import { fetchEventSource } from '@microsoft/fetch-event-source';
import { useSyncExternalStore } from 'react';
import type { Untrusted } from './operations';
import { address } from './place';
import type { Session } from './session';

export interface StreamEvent {
  /** Counts per receptionist. */
  seq: number;
  /** Whose it is; every event of a stream of all receptionists has it. */
  receptionist?: string;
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

/** Each receptionist the stream carries, with its sessions that go on. */
export type GoingOn = ReadonlyMap<string, ReadonlySet<string>>;

/** Where a stream of all receptionists stopped. Its owner keeps it, so a new connection goes on from there. */
export interface StreamPosition {
  /** The run of the service the numbers are of; they start again with it. */
  run?: string;
  seqs: Map<string, number>;
}

export interface EventStreamOptions {
  /** One receptionist; left out, every one this sign-in may reach. */
  slug?: string;
  /** Narrow the stream of one receptionist to one conversation session. */
  session?: string;
  /** Without `slug`: where to go on from, kept up to date. */
  position?: StreamPosition;
  /** Without `slug`: who is carried and what goes on, after each connection and whenever who changes. */
  onLive?(now: GoingOn): void;
  /** Without `slug`: the service started again, so its numbers did too and what it said before is over. */
  onRestart?(): void;
  /** Resume after this `seq` (sent as `Last-Event-ID`); omit to start with what the journal holds. */
  lastSeq?: number;
  onEvent(event: StreamEvent): void;
  /** Called when the server sends `reset`, before the stream reconnects. */
  onReset?(): void;
  auth: Session;
  onUnauthorized?(): void;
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

const LIVE = 'live';

function parseLive(
  payload: string,
): { run: string; seqs: Map<string, number>; sessions: Map<string, Set<string>> } | null {
  let body: unknown;
  try {
    body = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isObject(body) || typeof body.run !== 'string' || !isObject(body.receptionists)) return null;
  const seqs = new Map<string, number>();
  const sessions = new Map<string, Set<string>>();
  for (const [who, one] of Object.entries(body.receptionists)) {
    if (!isObject(one) || !Array.isArray(one.sessions)) continue;
    if (typeof one.seq === 'number' && Number.isSafeInteger(one.seq)) seqs.set(who, one.seq);
    sessions.set(who, new Set(one.sessions.filter((id): id is string => typeof id === 'string')));
  }
  return { run: body.run, seqs, sessions };
}

export function openEventStream(options: EventStreamOptions): EventStreamHandle {
  const { slug } = options;
  const params = new URLSearchParams(slug === undefined ? { receptionists: 'all' } : { slug });
  if (options.session) params.set('session', options.session);
  const url = address(`/api/v1/events/stream?${params.toString()}`);
  const retryMs = options.retryMs ?? 2000;

  let lastSeq = options.lastSeq;
  const position: StreamPosition = options.position ?? { seqs: new Map() };
  let closed = false;
  let refused = 0;
  let controller: AbortController | null = null;

  const inRun = (run: string) => {
    if (position.run === run) return;
    const before = position.run;
    position.run = run;
    position.seqs.clear();
    if (before !== undefined) options.onRestart?.();
  };
  const reached = (receptionist: string, seq: number) =>
    position.seqs.set(receptionist, Math.max(seq, position.seqs.get(receptionist) ?? 0));
  const resumeId = (): string | undefined => {
    if (slug !== undefined) return lastSeq === undefined ? undefined : String(lastSeq);
    if (position.run === undefined || position.seqs.size === 0) return undefined;
    return `${position.run}:${[...position.seqs].map(([who, seq]) => `${who}:${seq}`).join(',')}`;
  };

  /** A frame of a stream of all receptionists: `live`, or an event with whose it is. */
  function onSeveral(id: string, type: string, payload: string) {
    if (type === LIVE) {
      const now = parseLive(payload);
      if (!now) return;
      inRun(now.run);
      // One that is no longer carried is asked for from the start when it comes back.
      for (const who of [...position.seqs.keys()]) if (!now.seqs.has(who)) position.seqs.delete(who);
      for (const [who, seq] of now.seqs) reached(who, seq);
      options.onLive?.(now.sessions);
      return;
    }
    const [run = '', receptionist = '', seq = ''] = id.split(':');
    const event = parseFrame(seq, type, payload);
    if (!event || receptionist === '' || run === '') return;
    inRun(run);
    reached(receptionist, event.seq);
    options.onEvent({ ...event, receptionist });
  }

  /**
   * The reader makes a dropped connection again by itself, with the id of the last frame it read; that is the position
   * of one receptionist only, and not always the highest. So every request is given where this stream stopped.
   */
  const resumed: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    const from = resumeId();
    if (from === undefined) headers.delete(LAST_EVENT_ID);
    else headers.set(LAST_EVENT_ID, from);
    return (options.fetch ?? fetch)(input, { ...init, headers });
  };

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
    let reset = false;

    void fetchEventSource(url, {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: current.signal,
      openWhenHidden: true,
      fetch: resumed,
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
        if (slug === undefined) return onSeveral(message.id, message.event, message.data);
        const event = parseFrame(message.id, message.event, message.data);
        if (!event) return;
        if (lastSeq === undefined || event.seq > lastSeq) lastSeq = event.seq;
        options.onEvent({ ...event, receptionist: slug });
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
  /** Puts away every session that is neither going on nor has said how it ended: nobody will say so any more. */
  keep(goingOn: ReadonlySet<string>): void;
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
    keep(goingOn) {
      const over = new Set(view.filter((event) => event.type === 'session.ended').map((event) => event.sessionId));
      const stale = view.filter(({ sessionId: id }) => id !== '' && !goingOn.has(id) && !over.has(id));
      if (stale.length === 0) return;
      for (const event of stale) bySeq.delete(event.seq);
      publish();
    },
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
