// What Plivo says while the operator's phone is rung (PANT-3653). Plivo's documentation (read 27 December
// 2026) lists the `DialAction` values answer, connected, hangup and digits without saying what they mean, and
// does not say what `DialStatus` is when somebody answers and nobody presses the key. So a forward counts as
// taken only when `connected` came after `answer`; anything missing, or in an order not known, does not.
//
// Only event names and closed status words are kept or logged: never a number, a call id or what was pressed.

const KNOWN = ['answer', 'connected', 'hangup', 'digits'] as const;
export type DialEvent = (typeof KNOWN)[number] | 'other';

/** How many events of one dial are kept; a phone whose keys are pressed all through a call sends no more. */
const KEPT = 40;

/** How long the result of a dial waits for an event that is still on its way. */
export const EVENTS_WAIT_MS = 1500;

/** How long the operator has to press the key once their phone answered, in seconds. */
export const CONFIRM_SECONDS = 15;

/** answer, keys pressed, connected, then only keys and the end. Repeated posts were folded into one. */
const TAKEN = /^answer (digits )*connected ((digits|hangup) )*$/;

export const dialEventOf = (value: string | null): DialEvent =>
  (KNOWN as readonly (string | null)[]).includes(value) ? (value as DialEvent) : 'other';

/** Adds an event in the order it arrived; the carrier may post one twice. */
export function noteDialEvent(events: DialEvent[], event: DialEvent): void {
  if (events.at(-1) !== event && events.length < KEPT) events.push(event);
}

/** Whether the events prove that the operator accepted the call with the key. */
export const provesTaken = (events: readonly DialEvent[]): boolean =>
  TAKEN.test(events.map((event) => `${event} `).join(''));

/** A carrier's own status word for the log; anything else, a number say, is only `other`. */
export const statusWord = (value: string | null): string =>
  value === null || value === '' ? 'none' : /^[A-Za-z][A-Za-z_-]{0,39}$/.test(value) ? value : 'other';
