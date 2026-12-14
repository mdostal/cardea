// What setup does with a calendar before it stores anything (j3-calendar-contract-ics, J3.24, J3.25).
// The wizard's plan is static and never sees a protected value, so this sits around it, as the number
// choice of the phone path does:
//
//   at the terminal, after the answers   `confirmPrivateCalendar`: a feed address on this machine or a
//                                        private network needs a person's yes.
//   before anything is stored            `readCalendarOnce`: the chosen adapter reads the next seven
//                                        days with the values just given, held in memory.
//
// No reason given here holds the address, or anything a calendar server sent.
import type { AdapterDescriptor, Answers, Registry, Scope, Secret } from '@cardea/conversation';
import {
  CALENDAR_ICS_FEED_ID,
  ICS_FEED_PRIVATE_FIELD,
  ICS_FEED_SECRET_NAME,
  parseFeedUrl,
} from '../adapters/calendar/ics-feed/index.js';
import { CalendarReadError, type CalendarReader } from '../contracts/calendar.js';
import type { AdapterChoice } from '../settings/schema.js';
import { adapterChoiceKey, adapterFieldKey } from './plan.js';
import type { WizardPrompter } from './runner.js';
import { CALENDAR_CAPABILITY } from './steps/core.js';

const WINDOW_MS = 7 * 24 * 60 * 60_000;
const READ_LIMIT_MS = 20_000;

/** The answer that says a person allowed an address on this machine or a private network. */
export const PRIVATE_CALENDAR_KEY = adapterFieldKey(CALENDAR_ICS_FEED_ID, ICS_FEED_PRIVATE_FIELD);

/** True when the address just typed is on this machine or a private network, and is usable otherwise. */
function isPrivate(address: string): boolean {
  try {
    parseFeedUrl(address, { allowPrivate: false });
    return false;
  } catch (error) {
    if (!(error instanceof CalendarReadError) || error.reason !== 'private_address') throw error;
    return true;
  }
}

/**
 * At the terminal, after the plan's questions: asks before a calendar on this machine or a private
 * network is used. Returns the answers to go on with, or why the address cannot be used.
 */
export async function confirmPrivateCalendar(
  prompter: WizardPrompter,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
): Promise<{ ok: true; answers: Answers } | { ok: false; reason: string }> {
  const secret = secrets.get(adapterFieldKey(CALENDAR_ICS_FEED_ID, ICS_FEED_SECRET_NAME));
  if (answers[adapterChoiceKey(CALENDAR_CAPABILITY)] !== CALENDAR_ICS_FEED_ID || secret === undefined) {
    return { ok: true, answers };
  }
  try {
    if (!isPrivate(secret.reveal())) return { ok: true, answers };
  } catch (error) {
    if (error instanceof CalendarReadError) return { ok: false, reason: error.message };
    throw error;
  }
  const allowed = await prompter.confirm(
    'This address is on this machine or a private network. Go on only if the calendar there is yours. Use it?',
  );
  return allowed
    ? { ok: true, answers: { ...answers, [PRIVATE_CALENDAR_KEY]: true } }
    : { ok: false, reason: new CalendarReadError('private_address').message };
}

/** Reads the chosen calendar once, with the protected values by the name the adapter gave them. */
export async function readCalendarOnce(
  registry: Registry,
  receptionist: { slug: string; brand: string },
  choice: AdapterChoice,
  secrets: ReadonlyMap<string, Secret>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const adapter = registry.get(choice.id) as AdapterDescriptor<string>;
  const notStored = async (): Promise<never> => {
    throw new Error('setup has not stored anything yet');
  };
  const scope: Scope = {
    id: receptionist.slug,
    displayName: receptionist.brand,
    dir: '',
    secrets: { get: async (name) => secrets.get(name), set: notStored, delete: notStored },
  };
  let calendar: (CalendarReader & { dispose?(): Promise<void> }) | undefined;
  try {
    calendar = (await adapter.create(scope, choice.settings)) as typeof calendar;
    const now = Date.now();
    await calendar?.list(
      { from: new Date(now).toISOString(), to: new Date(now + WINDOW_MS).toISOString() },
      AbortSignal.timeout(READ_LIMIT_MS),
    );
    return { ok: true };
  } catch (error) {
    const why = error instanceof CalendarReadError ? error.message : 'The calendar could not be opened.';
    return { ok: false, reason: `the calendar was read once as a test and failed: ${why}` };
  } finally {
    await calendar?.dispose?.().catch(() => undefined);
  }
}
