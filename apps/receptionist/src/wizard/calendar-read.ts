// What setup does with a calendar before it stores anything (j3-calendar-contract-ics, J3.24, J3.25).
// The wizard's plan is static and never sees a protected value, so this sits around it, as the number
// choice of the phone path does:
//
//   at the terminal, after the answers   `confirmPrivateCalendar`: a feed address on this machine or a
//                                        private network needs a person's yes.
//   then, for an account                 `chooseCalendar`: the server lists the account's calendars and
//                                        the person picks the one to read.
//   before anything is stored            `readCalendarOnce`: the chosen adapter reads the next seven
//                                        days with the values just given, held in memory.
//
// No reason given here holds the address, or anything a calendar server sent.
import { type AdapterDescriptor, type Answers, type Registry, type Scope, Secret } from '@cardea/conversation';
import {
  CALDAV_PRIVATE_FIELD,
  CALDAV_SERVER_FIELD,
  CALENDAR_CALDAV_ID,
  CaldavSettingsSchema,
} from '../adapters/calendar/caldav/index.js';
import {
  CALENDAR_ICS_FEED_ID,
  ICS_FEED_PRIVATE_FIELD,
  ICS_FEED_SECRET_NAME,
  parseFeedUrl,
} from '../adapters/calendar/ics-feed/index.js';
import {
  CALENDAR_CHOICE_FIELD,
  type CalendarDirectory,
  type CalendarOption,
  CalendarReadError,
  type CalendarReader,
} from '../contracts/calendar.js';
import type { AdapterChoice } from '../settings/schema.js';
import { adapterChoiceKey, adapterFieldKey } from './plan.js';
import type { WizardPrompter } from './runner.js';
import { CALENDAR_CAPABILITY } from './steps/core.js';

const WINDOW_MS = 7 * 24 * 60 * 60_000;
const READ_LIMIT_MS = 20_000;

/** The answers that say a person allowed an address on this machine or a private network, by adapter. */
const PRIVATE_KEYS: Readonly<Record<string, string>> = {
  [CALENDAR_ICS_FEED_ID]: adapterFieldKey(CALENDAR_ICS_FEED_ID, ICS_FEED_PRIVATE_FIELD),
  [CALENDAR_CALDAV_ID]: adapterFieldKey(CALENDAR_CALDAV_ID, CALDAV_PRIVATE_FIELD),
};

/** True when these answers allow a calendar on this machine or a private network. */
export const allowsPrivateCalendar = (answers: Answers): boolean =>
  Object.values(PRIVATE_KEYS).some((key) => answers[key] === true);

/** The address the person gave the chosen adapter, when it is one that takes an address. */
function addressGiven(answers: Answers, secrets: ReadonlyMap<string, Secret>): string | undefined {
  switch (answers[adapterChoiceKey(CALENDAR_CAPABILITY)]) {
    case CALENDAR_ICS_FEED_ID:
      return secrets.get(adapterFieldKey(CALENDAR_ICS_FEED_ID, ICS_FEED_SECRET_NAME))?.reveal();
    case CALENDAR_CALDAV_ID:
      return String(answers[adapterFieldKey(CALENDAR_CALDAV_ID, CALDAV_SERVER_FIELD)] ?? '');
    default:
      return undefined;
  }
}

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
  const address = addressGiven(answers, secrets);
  if (address === undefined) return { ok: true, answers };
  try {
    if (!isPrivate(address)) return { ok: true, answers };
  } catch (error) {
    if (error instanceof CalendarReadError) return { ok: false, reason: error.message };
    throw error;
  }
  const allowed = await prompter.confirm(
    'This address is on this machine or a private network. Go on only if the calendar there is yours. Use it?',
  );
  return allowed
    ? { ok: true, answers: { ...answers, [privateKey(answers)]: true } }
    : { ok: false, reason: new CalendarReadError('private_address').message };
}

const privateKey = (answers: Answers): string =>
  PRIVATE_KEYS[String(answers[adapterChoiceKey(CALENDAR_CAPABILITY)])] as string;

/**
 * At the terminal, with the account just typed and held in memory only: shows the calendars it has and
 * asks which one to read. Returns the protected values with that calendar among them, or why there is
 * none to choose. Nothing is asked when the chosen adapter reads a single calendar.
 */
export async function chooseCalendar(
  registry: Registry,
  prompter: WizardPrompter,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
): Promise<{ ok: true; secrets: ReadonlyMap<string, Secret> } | { ok: false; reason: string }> {
  const id = answers[adapterChoiceKey(CALENDAR_CAPABILITY)];
  if (id !== CALENDAR_CALDAV_ID) return { ok: true, secrets };
  const settings = CaldavSettingsSchema.parse({
    server: answers[adapterFieldKey(id, CALDAV_SERVER_FIELD)],
    allowPrivate: answers[adapterFieldKey(id, CALDAV_PRIVATE_FIELD)] === true,
  });
  const prefix = adapterFieldKey(id, '');
  const own = new Map(
    [...secrets].flatMap(([key, value]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), value] as const] : [],
    ),
  );
  const scope = heldInMemory(String(answers.slug ?? ''), String(answers.brand ?? ''), own);
  let options: CalendarOption[];
  try {
    const account = (await (registry.get(id) as AdapterDescriptor<string>).create(scope, settings)) as CalendarReader &
      CalendarDirectory;
    options = await account.calendars(AbortSignal.timeout(READ_LIMIT_MS));
  } catch (error) {
    const why = error instanceof CalendarReadError ? error.message : 'The calendar could not be opened.';
    return { ok: false, reason: `the calendars of the account could not be listed: ${why}` };
  }
  if (options.length === 0) return { ok: false, reason: 'the account has no calendar that holds events.' };
  // Numbered, so that two calendars of one name can be told apart.
  const choices = options.map(({ name }, index) => `${index + 1}. ${name}`);
  prompter.step('Choose the calendar', 'Only this calendar is read. Invitations are looked for nowhere else.');
  const picked = await prompter.ask(
    { name: CALENDAR_CHOICE_FIELD, label: 'Calendar to read', kind: 'choice', required: true, choices },
    (value) => (choices.includes(String(value)) ? undefined : `choose one of: ${choices.join(', ')}.`),
  );
  const chosen = options[choices.indexOf(String(picked))] as CalendarOption;
  return {
    ok: true,
    secrets: new Map([...secrets, [adapterFieldKey(id, CALENDAR_CHOICE_FIELD), Secret.of(chosen.id)]]),
  };
}

/** A scope whose protected values were just typed and are stored nowhere yet. */
function heldInMemory(id: string, displayName: string, values: ReadonlyMap<string, Secret>): Scope {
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

/** Reads the chosen calendar once, with the protected values by the name the adapter gave them. */
export async function readCalendarOnce(
  registry: Registry,
  receptionist: { slug: string; brand: string },
  choice: AdapterChoice,
  secrets: ReadonlyMap<string, Secret>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const adapter = registry.get(choice.id) as AdapterDescriptor<string>;
  const scope = heldInMemory(receptionist.slug, receptionist.brand, secrets);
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
