// What setup does with `booking.google` before it stores anything (PANT-2726, S10.13, D69). The
// wizard's plan is static and never sees a protected value, so this sits around it, as the calendar
// permission does (wizard/calendar-read.ts):
//
//   at the terminal, after the answers   the person signs in as the concierge account in the browser
//                                        and allows Cardea to manage its calendars;
//   then, when no calendar was named     Cardea creates this receptionist's own secondary calendar
//                                        there, and its id becomes the answer.
//
// A permission already in the answers (a script that gives one) is used as it is and nothing is asked.
// No reason given here holds anything the provider sent.
import type { AdapterDescriptor, Answers, Registry, Scope, Secret } from '@cardea/conversation';
import {
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_CLIENT_FIELD,
  BOOKING_GOOGLE_GRANT_FIELD,
  BOOKING_GOOGLE_ID,
  type GoogleBookingSetup,
} from '../adapters/booking/google/index.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import { BookingError } from '../contracts/booking.js';
import { CalendarGrantError, CalendarReadError } from '../contracts/calendar.js';
import { adapterChoiceKey, adapterFieldKey } from './plan.js';
import type { WizardPrompter } from './runner.js';

const CREATE_LIMIT_MS = 20_000;

export type SettledBooking =
  { ok: true; answers: Answers; secrets: ReadonlyMap<string, Secret> } | { ok: false; reason: string };

/** A scope whose protected values were just typed and are stored nowhere yet. */
export function heldInMemory(id: string, displayName: string, values: ReadonlyMap<string, Secret>): Scope {
  const notStored = async (): Promise<never> => {
    throw new Error('setup has not stored anything yet');
  };
  return {
    id,
    displayName,
    dir: '',
    secrets: { get: async (name) => values.get(name), set: notStored, delete: notStored },
  };
}

/**
 * At the terminal, with the client just typed and held in memory only: the permission for the
 * concierge account, then this receptionist's own calendar when none was named. Nothing is asked
 * when the chosen booking adapter is not `booking.google`.
 */
export async function settleBooking(
  registry: Registry,
  prompter: WizardPrompter,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
  slug: string,
): Promise<SettledBooking> {
  if (answers[adapterChoiceKey(BOOKING_CAPABILITY)] !== BOOKING_GOOGLE_ID) return { ok: true, answers, secrets };
  const id = BOOKING_GOOGLE_ID;
  const prefix = adapterFieldKey(id, '');
  const own = new Map(
    [...secrets].flatMap(([key, value]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), value] as const] : [],
    ),
  );
  const calendarKey = adapterFieldKey(id, BOOKING_GOOGLE_CALENDAR_FIELD);
  const named = String(answers[calendarKey] ?? '').trim();
  const settings = { clientId: answers[adapterFieldKey(id, BOOKING_GOOGLE_CLIENT_FIELD)] };
  let setup: GoogleBookingSetup;
  try {
    const scope = heldInMemory(slug, String(answers.brand ?? ''), own);
    setup = (await (registry.get(id) as AdapterDescriptor<string>).create(scope, settings)) as GoogleBookingSetup;
  } catch {
    return { ok: false, reason: 'Cardea may not book on Google Calendar: the client could not be opened.' };
  }

  let permission = own.get(BOOKING_GOOGLE_GRANT_FIELD);
  if (permission === undefined) {
    prompter.step(
      'Allow Cardea to manage the concierge calendars',
      'Open the address below in a browser on this machine, sign in as the concierge account and allow Cardea to manage its calendars. Google may warn that the app is not verified: it is the one you just created.',
    );
    try {
      permission = await setup.grant((address, port) => {
        prompter.say([
          address,
          '',
          `Waiting for the browser on 127.0.0.1:${port}.`,
          `If your browser is on another machine, first run there: ssh -L ${port}:127.0.0.1:${port} <this machine>`,
        ]);
      }, new AbortController().signal);
    } catch (error) {
      const known = error instanceof CalendarGrantError || error instanceof CalendarReadError;
      return {
        ok: false,
        reason: `Cardea may not book on Google Calendar: ${known ? error.message : 'the permission could not be obtained.'}`,
      };
    }
  }
  const withPermission = new Map([...secrets, [adapterFieldKey(id, BOOKING_GOOGLE_GRANT_FIELD), permission]]);
  if (named !== '') return { ok: true, answers, secrets: withPermission };

  try {
    const created = await setup.provision(permission, { signal: AbortSignal.timeout(CREATE_LIMIT_MS) });
    prompter.say([`Created the calendar "${created.summary}" in the concierge account for ${slug}.`]);
    return { ok: true, answers: { ...answers, [calendarKey]: created.id }, secrets: withPermission };
  } catch (error) {
    const known = error instanceof CalendarReadError || error instanceof BookingError;
    return {
      ok: false,
      reason: `the receptionist's calendar could not be created: ${known ? error.message : 'Google did not answer as expected.'}`,
    };
  }
}
