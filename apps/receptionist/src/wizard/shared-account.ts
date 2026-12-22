// Cal.com as both calendar and booking is one account (PANT-3165, walkthrough #13): its key and address
// are asked once, on the calendar's step, and the booking adapter is given the same values. A settings
// run on booking alone asks its own step as before.
import type { Answers, Secret } from '@cardea/conversation';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import { CALENDAR_CAPABILITY, SECRET_PROVIDED } from './steps/core.js';

const choiceKey = (capability: string): string => `adapters.${capability}`;
const fieldKey = (adapterId: string, field: string): string => `${adapterId}.${field}`;

/** The booking adapter that shares the account of a calendar adapter, by booking adapter id. */
const SHARED_ACCOUNTS: Readonly<Record<string, { calendar: string; fields: readonly string[]; secret: string }>> =
  Object.freeze({
    'booking.calcom': { calendar: 'calendar.calcom', fields: ['baseUrl', 'allowPrivate'], secret: 'API_KEY' },
  });

/** The calendar whose account `bookingId` uses, when both are chosen in this run; else `undefined`. */
export function sharedCalendar(bookingId: unknown, answers: Answers): string | undefined {
  if (typeof bookingId !== 'string') return undefined;
  const shared = SHARED_ACCOUNTS[bookingId];
  return shared !== undefined && answers[choiceKey(CALENDAR_CAPABILITY)] === shared.calendar
    ? shared.calendar
    : undefined;
}

/**
 * The answers and protected values with the calendar's account given to the booking adapter too.
 * `held`: the calendar's values wait for a person's approval (D41), so its key is not handed on: the
 * booking key is missing until it is typed at the terminal, like any key the browser leaves there.
 */
export function withSharedAccount(
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
  held = false,
): { answers: Answers; secrets: ReadonlyMap<string, Secret> } {
  const booking = answers[choiceKey(BOOKING_CAPABILITY)];
  const calendar = sharedCalendar(booking, answers);
  if (calendar === undefined || typeof booking !== 'string') return { answers, secrets };
  const shared = SHARED_ACCOUNTS[booking] as (typeof SHARED_ACCOUNTS)[string];
  const out: Record<string, Answers[string]> = { ...answers };
  for (const field of shared.fields) {
    const value = answers[fieldKey(calendar, field)];
    if (value !== undefined) out[fieldKey(booking, field)] = value;
  }
  const from = fieldKey(calendar, shared.secret);
  const to = fieldKey(booking, shared.secret);
  const value = secrets.get(from);
  if (held || value === undefined) return { answers: out, secrets };
  out[to] = SECRET_PROVIDED;
  return { answers: out, secrets: new Map([...secrets, [to, value]]) };
}
