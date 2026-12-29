// The Server-Sent Events frame encoder (ui-sse-stream). Pure: no I/O, no clock. A frame is
// `id: <seq>`, `event: <type>` and ONE `data:` line of JSON `{ data, untrusted, at, sessionId }`
// (`meetingId` in place of `sessionId` on a `meeting.state`),
// with the session's `channel` ids when known and `stored: false` on text the call record will not
// keep, then a blank line. Trust rule: `data` carries ids, enums, numbers and booleans only (the event
// model enforces it); every piece of outside text stays under `untrusted` exactly as the event
// carries it, so a client can render it as text and never as markup or instructions. The JSON is
// produced by `JSON.stringify`, which escapes every line break inside a string, so outside text
// can never end the `data:` line, start a new field or forge a frame.
//
// A stream of several receptionists (PANT-3886) names whose each event is: `id: <run>:<slug>:<seq>` and a
// `receptionist` in the JSON. `seq` counts per receptionist and starts again with the service, so the id also names
// the run. Its client resumes with one position per receptionist: `Last-Event-ID: <run>:<slug>:<seq>,<slug>:<seq>`.

/** The parts of an event a frame needs: what the bus publishes and what the store keeps. */
export interface FrameEvent {
  seq: number;
  type: string;
  at: string;
  /** Absent on a `meeting.state`, which carries `meetingId` instead. */
  sessionId?: string;
  /** The meeting of a `meeting.state` (j3-meeting-join-contract). */
  meetingId?: string;
  data: unknown;
  untrusted?: unknown;
  channel?: { id: string; kind: string };
  /** False when the call record will not keep this event's text (after a recording stop). */
  stored?: boolean;
}

/** The SSE event name sent to a consumer that fell behind, just before it is closed. */
export const RESET_EVENT = 'reset';

/** The SSE event name that says, on a stream of several receptionists, who it carries and what is going on now. */
export const LIVE_EVENT = 'live';

/** Whose an event is, on a stream of several receptionists. */
export interface FrameOwner {
  run: string;
  receptionist: string;
}

/** One event as one SSE frame. */
export function formatFrame(event: FrameEvent, owner?: FrameOwner): string {
  const payload = JSON.stringify({
    ...(owner === undefined ? {} : { receptionist: owner.receptionist }),
    data: event.data,
    untrusted: event.untrusted ?? {},
    at: event.at,
    ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
    ...(event.meetingId === undefined ? {} : { meetingId: event.meetingId }),
    ...(event.channel === undefined ? {} : { channel: { id: event.channel.id, kind: event.channel.kind } }),
    ...(event.stored === false ? { stored: false } : {}),
  });
  const id = owner === undefined ? `${event.seq}` : `${owner.run}:${owner.receptionist}:${event.seq}`;
  return `id: ${id}\nevent: ${event.type}\ndata: ${payload}\n\n`;
}

/**
 * What the stream carries at this moment, sent once the replay is out and again when the receptionists change: for each
 * one its last `seq` and the ids of its sessions that have not ended. Whatever a client still shows as going on and
 * does not find here is over. It has no id.
 */
export function liveFrame(run: string, receptionists: Readonly<Record<string, { seq: number; sessions: string[] }>>) {
  return `event: ${LIVE_EVENT}\ndata: ${JSON.stringify({ run, receptionists })}\n\n`;
}

/** A comment line: keeps proxies and the client's idle timer from closing a quiet stream. */
export function heartbeat(): string {
  return ': heartbeat\n\n';
}

/**
 * The frame a slow consumer receives before it is closed: reconnect with `Last-Event-ID`, or fall
 * back to `calls.events`. Carries no id, so it does not move the client's resume point.
 */
export function resetFrame(reason: 'slow_consumer' | 'closing'): string {
  return `event: ${RESET_EVENT}\ndata: ${JSON.stringify({ reason })}\n\n`;
}

/**
 * The `Last-Event-ID` a client sent, as a sequence number: digits only, at most 15 of them.
 * `undefined` when absent; `null` when present but malformed (the route answers 400).
 */
export function parseLastEventId(header: string | string[] | undefined): number | undefined | null {
  if (header === undefined) return undefined;
  if (typeof header !== 'string' || !/^\d{1,15}$/.test(header)) return null;
  return Number(header);
}

/** Where a client of a stream of several receptionists stopped: the last `seq` it holds of each, in one run. */
export interface StreamCursor {
  run: string;
  seqs: ReadonlyMap<string, number>;
}

const CURSOR = /^([0-9a-f]{8}):([a-z0-9-]{1,32}:\d{1,15}(?:,[a-z0-9-]{1,32}:\d{1,15})*)$/;

/** The `Last-Event-ID` of a stream of several receptionists. `undefined` when absent; `null` when malformed. */
export function parseCursor(header: string | string[] | undefined): StreamCursor | undefined | null {
  if (header === undefined) return undefined;
  const [, run, seqs] = (typeof header === 'string' && CURSOR.exec(header)) || [];
  if (run === undefined || seqs === undefined) return null;
  return {
    run,
    seqs: new Map(
      seqs.split(',').map((one) => {
        const at = one.indexOf(':');
        return [one.slice(0, at), Number(one.slice(at + 1))];
      }),
    ),
  };
}
