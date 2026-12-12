// The receptionist's recorded calls (`apps/receptionist/test/fixtures/events`), as the stream hands
// them to the panel. The server's event type is imported as a type only: the UI bundle never loads
// a module from `apps/receptionist` (`test/build/no-server-import.test.ts`), and `src` cannot reach
// outside its own root, so the bridge between the two lives here in test code.

import type { ConversationEvent } from '../../../receptionist/src/events/types.ts';
import fitForward from '../../../receptionist/test/fixtures/events/fit-forward.events.json' with { type: 'json' };
import noFitMessage from '../../../receptionist/test/fixtures/events/no-fit-message.events.json' with { type: 'json' };
import type { StreamEvent } from '../../src/api/events';

/** What the stream sends for a server event (`id`, `event`, then this as `data`), parsed by the UI. */
export function toStreamEvent(event: ConversationEvent): StreamEvent {
  return {
    seq: event.seq,
    type: event.type,
    sessionId: event.sessionId,
    at: event.at,
    data: event.data as Record<string, unknown>,
    untrusted: (event.untrusted ?? {}) as StreamEvent['untrusted'],
    channel: event.channel,
  };
}

export const RAW_NO_FIT_MESSAGE = noFitMessage as unknown[];
export const RAW_FIT_FORWARD = fitForward as unknown[];

export const NO_FIT_MESSAGE: readonly StreamEvent[] = (noFitMessage as unknown as ConversationEvent[]).map(
  toStreamEvent,
);
export const FIT_FORWARD: readonly StreamEvent[] = (fitForward as unknown as ConversationEvent[]).map(toStreamEvent);

/** The same events moved to another session and later `seq`s (a second call on the receptionist). */
export function asSession(events: readonly StreamEvent[], sessionId: string, seqOffset: number, msOffset = 0) {
  return events.map((event) => ({
    ...event,
    sessionId,
    seq: event.seq + seqOffset,
    at: new Date(Date.parse(event.at) + msOffset).toISOString(),
  }));
}
