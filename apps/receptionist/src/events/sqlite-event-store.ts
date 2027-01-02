// The conversation events of a finished call, in the receptionist's own file (ui-event-store-ops).
// `writeAll` runs inside the end-of-call transaction of `recordCall`, so a call and its events are
// written together or not at all; no event is written while the call is live. Events that carry
// text after a recording stop are marked `stored: false` and never reach the disk.
import type { Store } from '../store/sqlite.js';
import type { ConversationEvent, ConversationEventType } from './types.js';
import { ConversationEventSchema, EVENT_UNTRUSTED_SOURCES, type UntrustedSource, type UntrustedText } from './types.js';

/** An event as it is kept with its call: the session envelope (receptionist, channel) is the call's. */
export interface CallEvent {
  seq: number;
  at: string;
  type: ConversationEventType;
  data: Record<string, unknown>;
  untrusted?: Record<string, UntrustedText>;
}

/** An event with whether it is (or will be) kept with the call record. */
export type MarkedEvent<E extends CallEvent = CallEvent> = E & { stored: boolean };

/** Event types whose whole point is text; after a recording stop they are not kept. */
const TEXT_EVENTS: ReadonlySet<ConversationEventType> = new Set([
  'turn.heard',
  'reply.spoken',
  'reply.translated',
  'translation.ready',
]);

/**
 * Marks which events are kept with the call. After a `recording.state` stop, text events are not
 * kept (`stored: false`), and other events lose their text, except `message.taken`: the message
 * is kept with its call whatever the recording state. The stop event itself and `session.ended`
 * are always kept. `stoppedBefore` says recording was already stopped before the first event.
 */
export function markStored<E extends CallEvent>(events: readonly E[], stoppedBefore = false): MarkedEvent<E>[] {
  let stopped = stoppedBefore;
  return events.map((event) => {
    if (event.type === 'recording.state') {
      stopped = (event.data as { to?: string }).to === 'stopped';
      return { ...event, stored: true };
    }
    if (!stopped || event.type === 'message.taken') return { ...event, stored: true };
    if (TEXT_EVENTS.has(event.type)) return { ...event, stored: false };
    const { untrusted: _text, ...rest } = event;
    return { ...rest, stored: true } as MarkedEvent<E>;
  });
}

/** Whether an event's text is kept with the call, given whether recording was stopped when it happened. */
export function isKept(event: Pick<CallEvent, 'type'>, stopped: boolean): boolean {
  return !stopped || !TEXT_EVENTS.has(event.type);
}

export interface EventStore {
  /**
   * Writes the call's kept events inside `tx`, the call's end-of-call transaction. Returns how many. `after` is the
   * last number the call has already, when these go on with it (PANT-4247).
   */
  writeAll(
    tx: Store,
    callId: string,
    events: readonly ConversationEvent[],
    stoppedBefore?: boolean,
    after?: number,
  ): Promise<number>;
  /** The kept events of `callId` with `seq > afterSeq`, oldest first, at most `limit`. */
  list(callId: string, afterSeq: number, limit: number): Promise<CallEvent[]>;
}

interface EventRow {
  seq: number;
  at: string;
  type: ConversationEventType;
  data_json: string;
  untrusted_json: string | null;
}

const isSource = (value: unknown): value is UntrustedSource =>
  typeof value === 'string' && (EVENT_UNTRUSTED_SOURCES as readonly string[]).includes(value);

/** Keeps only well-formed `{ text, source, truncated }` entries from a stored envelope. */
function readUntrusted(json: string | null): Record<string, UntrustedText> | undefined {
  if (json === null) return undefined;
  const parsed = JSON.parse(json) as Record<string, Partial<UntrustedText>>;
  const out: Record<string, UntrustedText> = {};
  for (const [field, value] of Object.entries(parsed)) {
    if (typeof value?.text === 'string' && isSource(value.source)) {
      out[field] = { text: value.text, source: value.source, truncated: value.truncated === true };
    }
  }
  return out;
}

export function createSqliteEventStore(store: Store): EventStore {
  return {
    async writeAll(tx, callId, events, stoppedBefore, after = 0) {
      let written = 0;
      for (const event of markStored(events, stoppedBefore)) {
        if (!event.stored) continue;
        // A malformed event never reaches the disk (the bus already validated it; this is a guard).
        if (!ConversationEventSchema.safeParse(withoutMark(event)).success) continue;
        const untrusted = event.untrusted && Object.keys(event.untrusted).length > 0 ? event.untrusted : undefined;
        await tx.run(
          'insert into call_events (call_id, seq, at, type, data_json, untrusted_json) values (?, ?, ?, ?, ?, ?)',
          [
            callId,
            after + event.seq,
            event.at,
            event.type,
            JSON.stringify(event.data),
            untrusted ? JSON.stringify(untrusted) : null,
          ],
        );
        written += 1;
      }
      return written;
    },
    async list(callId, afterSeq, limit) {
      const rows = await store.all<EventRow>(
        `select seq, at, type, data_json, untrusted_json from call_events
           where call_id = ? and seq > 0 and seq > ? order by seq limit ?`,
        [callId, afterSeq, limit],
      );
      return rows.map((row) => {
        const untrusted = readUntrusted(row.untrusted_json);
        return {
          seq: row.seq,
          at: row.at,
          type: row.type,
          data: JSON.parse(row.data_json) as Record<string, unknown>,
          ...(untrusted ? { untrusted } : {}),
        };
      });
    },
  };
}

function withoutMark<E extends CallEvent>(event: MarkedEvent<E>): E {
  const { stored: _stored, ...rest } = event;
  return rest as unknown as E;
}
