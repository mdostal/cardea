// The event stream core (ui-sse-stream): replay, then follow the bus, with a heartbeat and limits.
// It never touches HTTP; `plugin.ts` hands it a sink over the raw response, and the tests hand it
// an array. Trust rules:
// - A consumer can never slow the bus. The bus listener only encodes and hands bytes to the sink;
//   it never waits. A consumer whose unsent bytes pass `maxPendingBytes` gets `event: reset` and is
//   closed, and its listener is removed in the same call.
// - One receptionist's stream never carries another's events (D10): the bus subscription and every
//   replay read are keyed on the receptionist the caller was authorised for. A stream of several (PANT-3886) is one
//   such feed for each receptionist the caller may reach, and `follow` takes a feed away as soon as the reach shrinks.
// - Reconnecting misses nothing on a stream of several: it resumes each receptionist where the client stopped, sends
//   what a call said that ended meanwhile, and the events the journal never holds (a meeting's state) from a short
//   list kept here for it, in memory only. Then it says what is going on now, so nothing stays "live" by mistake.
// - Open streams are capped per token and per receptionist, so a leaked token cannot exhaust the
//   process with idle streams.
import { randomBytes } from 'node:crypto';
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
import { type FrameEvent, formatFrame, heartbeat, liveFrame, resetFrame, type StreamCursor } from './frames.js';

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

/** The events the journal never holds, kept per receptionist for a stream of several that comes back. */
const KEPT_ASIDE = 500;
/** A stream of several waits for as many times the bytes of one, up to this. */
const MOST_SHARES = 8;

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

/** Events only the operator's stream hears; the journal never holds them. */
type AsideEvent =
  | MeetingStateEvent
  | MeetingChatEvent
  | MeetingKnockEvent
  | MeetingCoverEvent
  | ValueRatedEvent
  | CompanionEvent
  | MeetingPeopleEvent
  | ScreenEvent;

const isAside = (event: ConversationEvent | AsideEvent): event is AsideEvent =>
  'meetingId' in event || event.type === 'value.rated';
/** The inside step's notes: never for a caller limited to some receptionists (s18-notice). */
const isPrivate = (event: AsideEvent) => event.type.startsWith('companion.');

interface Caller {
  restricted?: boolean;
  /** The id of the token the stream was authorised with; the per-token cap counts it. */
  tokenId: string;
}

export interface OneReceptionistRequest extends Caller {
  /** The receptionist (the bus `scopeId`); the caller was authorised for it. */
  scopeId: string;
  /** Only this session's events; all of the receptionist's live sessions when absent. */
  sessionId?: string;
  /** Replay events with `seq` above this (`Last-Event-ID`); 0 replays what the journal holds. */
  afterSeq?: number;
}

export interface SeveralRequest extends Caller {
  /** Every receptionist the caller was authorised for; more or fewer later through `follow`. */
  scopeIds: readonly string[];
  /** Where the client stopped. One of another run of the service says nothing about this one. */
  cursor?: StreamCursor;
}

export type OpenStreamRequest = OneReceptionistRequest | SeveralRequest;

export interface OpenStream {
  /** Resolves when the replay was written and the stream follows the bus. */
  readonly ready: Promise<void>;
  /** On a stream of several: carries exactly these receptionists from now on. Does nothing on a stream of one. */
  follow(scopeIds: readonly string[]): void;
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

/** One receptionist's part of a stream. */
interface Feed {
  scopeId: string;
  afterSeq: number;
  following: boolean;
  held: (ConversationEvent | AsideEvent)[];
  /** What the replay carried, while the held events are sent after it; empty once the feed follows the bus. */
  carried: Set<number>;
  detach(): void;
}

/** Builds the stream registry of one process. */
export function createEventStream(deps: EventStreamDeps): EventStreams {
  const { bus, journal } = deps;
  const limits: StreamLimits = { ...STREAM_LIMITS, ...deps.limits };
  const clock = deps.clock ?? realStreamClock;
  // `seq` starts again with the process, so a position is only good in the run that gave it out.
  const run = randomBytes(4).toString('hex');
  const open = new Set<{ tokenId: string; carries(scopeId: string): boolean; close(): void }>();
  let disposed = false;

  /** A live event with whether the call record will keep its text. */
  const fromBus = (event: ConversationEvent): FrameEvent => ({
    ...event,
    stored: isKept(event, journal.stoppedAt(event.sessionId, event.seq)),
  });

  const subscribeAside = (scopeId: string, restricted: boolean, fn: (event: AsideEvent) => void): (() => void) => {
    const scope = { scopeId };
    const offs = [
      // Meeting states (j3-meeting-join-contract), who knocks, cover for me, the chat, who is on (s24-screen-shell).
      bus.subscribeMeetings(scope, fn),
      bus.subscribeKnock(scope, fn),
      bus.subscribeCover(scope, fn),
      bus.subscribeChat(scope, fn),
      bus.subscribePeople(scope, fn),
      bus.subscribeValue(scope, fn),
      // The call screen's channel (s24-listening-gate `screen.state`, s24-own-notes `screen.note`).
      bus.subscribeScreen(scope, fn),
      ...(restricted ? [] : [bus.subscribeCompanion(scope, fn)]),
    ];
    return () => {
      for (const off of offs) off();
    };
  };

  /** Per receptionist, from the first stream of several that carried it: what the journal would not have. */
  const aside = new Map<string, { events: AsideEvent[]; off(): void }>();
  const keepAside = (scopeId: string) => {
    if (aside.has(scopeId)) return;
    const events: AsideEvent[] = [];
    const off = subscribeAside(scopeId, false, (event) => {
      events.push(event);
      if (events.length > KEPT_ASIDE) events.shift();
    });
    aside.set(scopeId, { events, off });
  };

  /** What the journal, then the store, holds of one receptionist after `afterSeq`, oldest first. */
  async function replayOne(req: OneReceptionistRequest, afterSeq: number): Promise<FrameEvent[]> {
    const { scopeId, sessionId } = req;
    if (sessionId === undefined) {
      return journal
        .liveSessions(scopeId)
        .flatMap((s) => journal.since(scopeId, s.sessionId, afterSeq)?.events ?? [])
        .map(fromBus)
        .sort((a, b) => a.seq - b.seq);
    }
    const live = journal.since(scopeId, sessionId, afterSeq);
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

  /** One receptionist of several: the live sessions, or for a client that comes back all that happened since. */
  function replayFeed(scopeId: string, since: number | undefined, restricted: boolean): FrameEvent[] {
    const sessions =
      since === undefined ? journal.liveSessions(scopeId).map((s) => s.sessionId) : journal.heldSessions(scopeId);
    const events = sessions.flatMap((id) => journal.since(scopeId, id, since ?? 0)?.events ?? []).map(fromBus);
    const others = since === undefined ? [] : (aside.get(scopeId)?.events ?? []);
    const missed = others.filter((event) => event.seq > (since ?? 0) && !(restricted && isPrivate(event)));
    return [...events, ...missed].sort((a, b) => a.seq - b.seq);
  }

  return {
    open(req, sink) {
      const several = 'scopeIds' in req;
      const wanted = several ? [...new Set(req.scopeIds)] : [req.scopeId];
      const restricted = req.restricted === true;
      const streams = [...open];
      if (
        disposed ||
        streams.filter((s) => s.tokenId === req.tokenId).length >= limits.perToken ||
        wanted.some((scopeId) => streams.filter((s) => s.carries(scopeId)).length >= limits.perReceptionist)
      ) {
        return { ok: false, status: 429, message: STREAM_CAP_MESSAGE };
      }

      let closed = false;
      const feeds = new Map<string, Feed>();
      const entry = { tokenId: req.tokenId, carries: (id: string) => feeds.has(id), close: () => stop(false) };
      const mostPending = () => limits.maxPendingBytes * Math.min(MOST_SHARES, Math.max(1, feeds.size));

      // Queues; never waits. Past the byte limit the consumer is reset and dropped.
      const put = (chunk: string) => {
        if (closed) return;
        sink.write(chunk);
        if (sink.pendingBytes() > mostPending()) stop(true);
      };
      const write = (feed: Feed, event: FrameEvent) =>
        put(formatFrame(event, several ? { run, receptionist: feed.scopeId } : undefined));
      // Not by the highest `seq` sent: a listener that publishes while the bus fans an event out (the screen room on
      // `sitting_in`) is heard first, and the event under it still goes out (s24-rehearsal).
      const send = (feed: Feed, event: ConversationEvent | AsideEvent) => {
        if (event.seq <= feed.afterSeq || feed.carried.has(event.seq)) return;
        write(feed, isAside(event) ? event : fromBus(event));
      };

      // Subscribed before the replay is read, so nothing published meanwhile is missed; events seen
      // during the replay are held and sent after it, minus any the replay already carried.
      const attach = (scopeId: string, afterSeq: number, sessionId?: string): Feed => {
        const hear = (event: ConversationEvent | AsideEvent) => {
          if (closed) return;
          if (feed.following) send(feed, event);
          else feed.held.push(event);
        };
        const offs = [
          bus.subscribe(sessionId === undefined ? { scopeId } : { scopeId, sessionId }, hear),
          // The rest is for a receptionist-wide stream only, never one of a single session.
          ...(sessionId === undefined ? [subscribeAside(scopeId, restricted, hear)] : []),
        ];
        const feed: Feed = {
          scopeId,
          afterSeq,
          following: false,
          held: [],
          carried: new Set(),
          detach() {
            for (const off of offs) off();
            feed.held.length = 0;
          },
        };
        feeds.set(scopeId, feed);
        return feed;
      };
      const catchUp = (feed: Feed, events: readonly FrameEvent[]) => {
        for (const event of events) write(feed, event);
        feed.carried = new Set(events.map((event) => event.seq));
        for (const event of feed.held.splice(0)) send(feed, event);
        feed.carried = new Set();
        feed.following = true;
      };
      /** Who is carried, and what is going on with each. */
      const sayLive = () =>
        put(
          liveFrame(
            run,
            Object.fromEntries(
              [...feeds.keys()].map((scopeId) => [
                scopeId,
                { seq: bus.lastSeq(scopeId), sessions: journal.liveSessions(scopeId).map((s) => s.sessionId) },
              ]),
            ),
          ),
        );

      const beat = clock.setInterval(() => put(heartbeat()), limits.heartbeatMs);

      function stop(reset: boolean) {
        if (closed) return;
        closed = true;
        for (const feed of feeds.values()) feed.detach();
        clock.clearInterval(beat);
        open.delete(entry);
        if (reset) sink.write(resetFrame('slow_consumer'));
        sink.close();
      }

      open.add(entry);
      const cursor = several && req.cursor?.run === run ? req.cursor.seqs : undefined;
      let ready: Promise<void>;
      if (several) {
        for (const scopeId of wanted) {
          keepAside(scopeId);
          attach(scopeId, cursor?.get(scopeId) ?? 0);
        }
        ready = Promise.resolve().then(() => {
          if (closed) return;
          for (const feed of feeds.values())
            if (!feed.following) catchUp(feed, replayFeed(feed.scopeId, cursor?.get(feed.scopeId), restricted));
          sayLive();
        });
      } else {
        const feed = attach(req.scopeId, req.afterSeq ?? 0, req.sessionId);
        ready = replayOne(req, feed.afterSeq).then(
          (events) => catchUp(feed, events),
          () => stop(false),
        );
      }

      return {
        ok: true,
        stream: {
          ready,
          follow(scopeIds) {
            if (!several || closed) return;
            const now = new Set(scopeIds);
            const gone = [...feeds.values()].filter((feed) => !now.has(feed.scopeId));
            const fresh = [...now].filter((scopeId) => !feeds.has(scopeId));
            if (gone.length === 0 && fresh.length === 0) return;
            for (const feed of gone) {
              feed.detach();
              feeds.delete(feed.scopeId);
            }
            for (const scopeId of fresh) {
              keepAside(scopeId);
              catchUp(attach(scopeId, 0), replayFeed(scopeId, undefined, restricted));
            }
            sayLive();
          },
          close: () => stop(false),
        },
      };
    },
    count: (tokenId) => (tokenId === undefined ? open.size : [...open].filter((s) => s.tokenId === tokenId).length),
    dispose() {
      disposed = true;
      for (const entry of [...open]) entry.close();
      for (const one of aside.values()) one.off();
      aside.clear();
    },
  };
}
