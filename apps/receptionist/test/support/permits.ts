// Permits for tests of one adapter: what the gate gives it, without a gate. Only tests and the gate make them
// (test/boundary/outgoing-gate.test.ts).
import type { BookingAdapter, BookingRequest, BookingRescheduleRequest } from '../../src/contracts/booking.js';
import type { MessageChannelParts, ThreadRef } from '../../src/contracts/channel.js';
import type { SendPermit } from '../../src/contracts/outgoing.js';
import type { ChannelGate } from '../../src/outgoing/message.js';
import { calendarText, mintPermit } from '../../src/outgoing/permit.js';

const hand = async () => {};

/** For one text in one thread. */
export const permitFor = (thread: string, text: string, recipients?: readonly string[]): SendPermit =>
  mintPermit({ thread, text, ...(recipients === undefined ? {} : { recipients }), hand });

export const calendarPermit = (act: Parameters<typeof calendarText>[0], of: unknown): SendPermit =>
  permitFor('', calendarText(act, of));

/** Posts one text as the gate would let it. */
export const post = (parts: Pick<MessageChannelParts, 'deliver'>, to: ThreadRef, text: string) =>
  parts.deliver(to, text, permitFor(to.id, text));

export const bookIt = (adapter: BookingAdapter, request: BookingRequest, signal: AbortSignal) =>
  adapter.book(request, signal, calendarPermit('book', request));

export const cancelIt = (adapter: BookingAdapter, id: string, signal: AbortSignal) =>
  adapter.cancel(id, signal, calendarPermit('cancel', id));

export const moveIt = (adapter: BookingAdapter, request: BookingRescheduleRequest, signal: AbortSignal) => {
  if (adapter.reschedule === undefined) throw new Error('This adapter moves nothing.');
  return adapter.reschedule(request, signal, calendarPermit('move', request));
};

/** A gate that lets everything through, for a rig that has no receptionist file and tests something else. */
export const openGate: ChannelGate = {
  send: ({ thread, text, to }, deliver) => {
    const addresses = [...(to.emails ?? []), ...(to.phones ?? [])];
    return deliver(permitFor(thread, text, addresses.length === 0 ? undefined : addresses));
  },
  draft: async ({ thread, text }, write) => ({ value: await write(permitFor(thread, text)) }),
  onTop: async () => undefined,
};
