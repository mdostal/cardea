// The event stream core (ui-sse-stream): replay, then follow the bus, with a heartbeat and limits.
// It never touches HTTP; `plugin.ts` hands it a sink over the raw response, and the tests hand it
// an array. Trust rules:
// - A consumer can never slow the bus. The bus listener only encodes and hands bytes to the sink;
//   it never waits. A consumer whose unsent bytes pass `maxPendingBytes` gets `event: reset` and is
//   closed, and its listener is removed in the same call.
// - One receptionist's stream never carries another's events (D10): the bus subscription and every
//   replay read are keyed on the receptionist the caller was authorised for.
// - Open streams are capped per token and per receptionist, so a leaked token cannot exhaust the
//   process with idle streams.
import type { ConversationEventBus } from '../../events/bus.js';
import type { LiveJournal } from '../../events/journal.js';
import { type CallEvent, isKept } from '../../events/sqlite-event-store.js';
import type {
  CompanionEvent,
  ConversationEvent,
  MeetingChatEvent,
  MeetingCoverEvent,
  MeetingKnockEvent,
  MeetingPeopleEvent,
  MeetingStateEvent,
  ScreenEvent,
  ValueRatedEvent,
} from '../../events/types.js';
import { type FrameEvent, formatFrame, heartbeat, resetFrame } from './frames.js';

/** Where a stream's bytes go. `plugin.ts` implements it over the raw HTTP response. */
export interface StreamSink {
  /** Queues `chunk` for the client. Never blocks. */
  write(chunk: string): void;
  /** Bytes written but not yet taken by the client. */
  pendingBytes(): number;
  /** Ends the response. Called once. */
  close(): void;
}

/** The finished calls of a receptionist, read after the live journal no longer holds a session. */
export interface StreamEventStore {
  /** The kept events of `sessionId` with `seq > afterSeq`, oldest first; `undefined` for an unknown call. */
  listEvents(scopeId: string, sessionId: string, afterSeq: number, limit: number): Promise<CallEvent[] | undefined>;
}

/** Timers, injected so a test can run the heartbeat on a fake clock. */
export interface StreamClock {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface StreamLimits {
  /** Open streams per token id. */
  perToken: number;
  /** Open streams per receptionist. */
  perReceptionist: number;
  /** Unsent bytes past which a consumer is reset. */
  maxPendingBytes: number;
  heartbeatMs: number;
}

export const STREAM_LIMITS: Readonly<StreamLimits> = Object.freeze({
  // More than the six connections a browser opens to one address, so its tabs never meet this limit (PANT-3650).
  perToken: 8,
  perReceptionist: 32,
  maxPendingBytes: 256 * 1024,
  heartbeatMs: 15_000,
});

/** The fixed 429 message; it never repeats anything the caller sent. */
export const STREAM_CAP_MESSAGE = 'Too many open event streams for this token or receptionist; close one and retry.';

/** How many stored events one replay page reads. */
const STORE_PAGE = 500;

export const realStreamClock: StreamClock = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface OpenStreamRequest {
  restricted?: boolean;
  /** The id of the token the stream was authorised with; the per-token cap counts it. */
  tokenId: string;
  /** The receptionist (the bus `scopeId`); the caller was authorised for it. */
  scopeId: string;
  /** Only this session's events; all of the receptionist's live sessions when absent. */
  sessionId?: string;
  /** Replay events with `seq` above this (`Last-Event-ID`); 0 replays what the journal holds. */
  afterSeq?: number;
}

export interface OpenStream {
  /** Resolves when the replay was written and the stream follows the bus. */
  readonly ready: Promise<void>;
  /** Stops the stream: unsubscribes, stops the heartbeat, frees its slot. Idempotent. */
  close(): void;
}

export type OpenResult = { ok: true; stream: OpenStream } | { ok: false; status: 429; message: string };

export interface EventStreamDeps {
  bus: ConversationEventBus;
  journal: LiveJournal;
  store?: StreamEventStore;
  limits?: Partial<StreamLimits>;
  clock?: StreamClock;
}

export interface EventStreams {
  open(request: OpenStreamRequest, sink: StreamSink): OpenResult;
  /** Open streams, in total or for one token id. */
  count(tokenId?: string): number;
  /** Closes every open stream; later `open` calls are refused. */
  dispose(): void;
}

/** Builds the stream registry of one process. */
export function createEventStream(deps: EventStreamDeps): EventStreams {
  const limits: StreamLimits = { ...STREAM_LIMITS, ...deps.limits };
  const clock = deps.clock ?? realStreamClock;
  const open = new Set<{ tokenId: string; scopeId: string; close(): void }>();
  let disposed = false;

  const countWhere = (pred: (s: { tokenId: string; scopeId: string }) => boolean) => [...open].filter(pred).length;

  /** A live event with whether the call record will keep its text. */
  const fromBus = (event: ConversationEvent): FrameEvent => ({
    ...event,
    stored: isKept(event, deps.journal.stoppedAt(event.sessionId, event.seq)),
  });

  /** What the journal, then the store, holds after `afterSeq`, oldest first. */
  async function replay(req: OpenStreamRequest, afterSeq: number): Promise<FrameEvent[]> {
    const { scopeId, sessionId } = req;
    if (sessionId === undefined) {
      return deps.journal
        .liveSessions(scopeId)
        .flatMap((s) => deps.journal.since(scopeId, s.sessionId, afterSeq)?.events ?? [])
        .map(fromBus)
        .sort((a, b) => a.seq - b.seq);
    }
    const live = deps.journal.since(scopeId, sessionId, afterSeq);
    if (live !== undefined || deps.store === undefined) return (live?.events ?? []).map(fromBus);
    const out: FrameEvent[] = [];
    let after = afterSeq;
    for (;;) {
      const page = await deps.store.listEvents(scopeId, sessionId, after, STORE_PAGE);
      if (page === undefined || page.length === 0) break;
      out.push(...page.map((e) => ({ ...e, sessionId })));
      after = page.at(-1)?.seq ?? after;
      if (page.length < STORE_PAGE) break;
    }
    return out;
  }

  return {
    open(req, sink) {
      if (
        disposed ||
        countWhere((s) => s.tokenId === req.tokenId) >= limits.perToken ||
        countWhere((s) => s.scopeId === req.scopeId) >= limits.perReceptionist
      ) {
        return { ok: false, status: 429, message: STREAM_CAP_MESSAGE };
      }

      let closed = false;
      let following = false;
      const afterSeq = req.afterSeq ?? 0;
      // What the replay carried, while the held events are sent after it; empty once the stream follows the bus.
      let carried = new Set<number>();
      const held: (
        | ConversationEvent
        | MeetingStateEvent
        | MeetingChatEvent
        | MeetingKnockEvent
        | MeetingCoverEvent
        | ValueRatedEvent
        | CompanionEvent
        | MeetingPeopleEvent
        | ScreenEvent
      )[] = [];

      const entry = { tokenId: req.tokenId, scopeId: req.scopeId, close: () => stop(false) };

      // Encodes and queues; never waits. Past the byte limit the consumer is reset and dropped.
      const write = (event: FrameEvent) => {
        if (closed) return;
        sink.write(formatFrame(event));
        if (sink.pendingBytes() > limits.maxPendingBytes) stop(true);
      };
      // Not by the highest `seq` sent: a listener that publishes while the bus fans an event out (the screen room on
      // `sitting_in`) is heard first, and the event under it still goes out (s24-rehearsal).
      const send = (event: FrameEvent) => {
        if (event.seq <= afterSeq || carried.has(event.seq)) return;
        write(event);
      };

      // Subscribed before the replay is read, so nothing published meanwhile is missed; events seen
      // during the replay are held and sent after it, minus any the replay already carried.
      const unsubscribe = deps.bus.subscribe(
        req.sessionId === undefined ? { scopeId: req.scopeId } : { scopeId: req.scopeId, sessionId: req.sessionId },
        (event) => {
          if (following) send(fromBus(event));
          else if (!closed) held.push(event);
        },
      );
      // A receptionist-wide stream also carries meeting states (j3-meeting-join-contract). They are
      // live only: the journal never holds them, so a replay has none to send.
      const unsubscribeMeetings =
        req.sessionId === undefined
          ? deps.bus.subscribeMeetings({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      const unsubscribeKnock =
        req.sessionId === undefined
          ? deps.bus.subscribeKnock({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      const unsubscribeCover =
        req.sessionId === undefined
          ? deps.bus.subscribeCover({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      const unsubscribeValue =
        req.sessionId === undefined
          ? deps.bus.subscribeValue({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      // The inside step's notes (s18-notice): a receptionist-wide stream only, which needs `read_sensitive`.
      const unsubscribeCompanion =
        !req.restricted && req.sessionId === undefined
          ? deps.bus.subscribeCompanion({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      // Who is on (s24-screen-shell): a receptionist-wide stream only, like the notes.
      const unsubscribePeople =
        req.sessionId === undefined
          ? deps.bus.subscribePeople({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      // The call screen's channel (s24-listening-gate `screen.state`, s24-own-notes `screen.note`): receptionist-wide
      // only, like who is on.
      const unsubscribeScreen =
        req.sessionId === undefined
          ? deps.bus.subscribeScreen({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      const unsubscribeChat =
        req.sessionId === undefined
          ? deps.bus.subscribeChat({ scopeId: req.scopeId }, (event) => {
              if (following) send(event);
              else if (!closed) held.push(event);
            })
          : () => {};
      const beat = clock.setInterval(() => {
        if (closed) return;
        sink.write(heartbeat());
        if (sink.pendingBytes() > limits.maxPendingBytes) stop(true);
      }, limits.heartbeatMs);

      function stop(reset: boolean) {
        if (closed) return;
        closed = true;
        unsubscribe();
        unsubscribeMeetings();
        unsubscribeChat();
        unsubscribeKnock();
        unsubscribeCover();
        unsubscribeValue();
        unsubscribeCompanion();
        unsubscribePeople();
        unsubscribeScreen();
        clock.clearInterval(beat);
        held.length = 0;
        open.delete(entry);
        if (reset) sink.write(resetFrame('slow_consumer'));
        sink.close();
      }

      open.add(entry);
      const ready = replay(req, afterSeq).then(
        (events) => {
          for (const event of events) write(event);
          carried = new Set(events.map((event) => event.seq));
          for (const event of held.splice(0))
            send('meetingId' in event || event.type === 'value.rated' ? event : fromBus(event));
          carried = new Set();
          following = true;
        },
        () => stop(false),
      );
      return { ok: true, stream: { ready, close: () => stop(false) } };
    },
    count: (tokenId) => (tokenId === undefined ? open.size : countWhere((s) => s.tokenId === tokenId)),
    dispose() {
      disposed = true;
      for (const entry of [...open]) entry.close();
    },
  };
}
