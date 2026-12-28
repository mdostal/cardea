// The Server-Sent Events frame encoder (ui-sse-stream). Pure: no I/O, no clock. A frame is
// `id: <seq>`, `event: <type>` and ONE `data:` line of JSON `{ data, untrusted, at, sessionId }`
// (`meetingId` in place of `sessionId` on a `meeting.state`),
// with the session's `channel` ids when known and `stored: false` on text the call record will not
// keep, then a blank line. Trust rule: `data` carries ids, enums, numbers and booleans only (the event
// model enforces it); every piece of outside text stays under `untrusted` exactly as the event
// carries it, so a client can render it as text and never as markup or instructions. The JSON is
// produced by `JSON.stringify`, which escapes every line break inside a string, so outside text
// can never end the `data:` line, start a new field or forge a frame.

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

/** One event as one SSE frame. */
export function formatFrame(event: FrameEvent): string {
  const payload = JSON.stringify({
    data: event.data,
    untrusted: event.untrusted ?? {},
    at: event.at,
    ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
    ...(event.meetingId === undefined ? {} : { meetingId: event.meetingId }),
    ...(event.channel === undefined ? {} : { channel: { id: event.channel.id, kind: event.channel.kind } }),
    ...(event.stored === false ? { stored: false } : {}),
  });
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${payload}\n\n`;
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
