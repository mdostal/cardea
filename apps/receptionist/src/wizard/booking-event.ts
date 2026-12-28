import type { Answers, Registry, Scope, Secret } from '@cardea/conversation';
import type { BookingAdapter, BookingEventType } from '../contracts/booking.js';
import { machineTimeZone } from '../meetings/chat/time.js';
import type { CoreWizardStep } from './plan.js';
import type { WizardPrompter } from './runner.js';
import { withSharedAccount } from './shared-account.js';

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

export const bookingStep: CoreWizardStep = {
  id: 'booking_event',
  title: 'Offer appointments for approval',
  help: 'A person approves each request. Choose the time zone for offering times. You will pick the event from your account before saving.',
  fields: [
    {
      name: 'booking.time_zone',
      label: 'Time zone (for example Europe/Paris)',
      kind: 'text',
      required: true,
      suggested: machineTimeZone(),
    },
    {
      name: 'booking.event_type',
      label: 'Event ID or Calendly URI',
      kind: 'text',
      required: false,
      silent: true,
      default: '',
    },
  ],
  check(answers) {
    const zone = String(answers['booking.time_zone']);
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      if (zone.length <= 80) return undefined;
    } catch {
      /* invalid zone */
    }
    return 'Give a valid booking.time_zone such as Europe/Paris.';
  },
};

/**
 * Booking on Google Calendar (PANT-3418): its one meeting type is the adapter's own, so only the time zone
 * is asked.
 */
export const googleBookingStep: CoreWizardStep = {
  ...bookingStep,
  help: "A person approves each request. Choose the time zone for offering times; the meeting type is the calendar's own.",
  // A setup that does not ask (the browser's Google consent, an answers document) takes this machine's zone.
  fields: bookingStep.fields.map((field) =>
    field.name === 'booking.time_zone' ? { ...field, default: machineTimeZone() } : field,
  ),
};

/**
 * What the booking step saves: the event chosen on Cal.com or Calendly, and for every booking calendar the
 * time zone for offering times (this machine's when none was given, PANT-3418), so it is never UTC unasked.
 */
export function bookingChoice(answers: Answers) {
  const google = answers['adapters.booking'] === 'booking.google';
  if (!answers['booking.event_type'] && !google) return undefined;
  return {
    ...(answers['booking.event_type'] ? { event_type: String(answers['booking.event_type']) } : {}),
    time_zone: answers['booking.time_zone'] ? String(answers['booking.time_zone']) : machineTimeZone(),
    mode: 'hold' as const,
  };
}

export async function checkBookingEvent(
  registry: Registry,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
  slug: string,
  prompt?: WizardPrompter,
  /** The calendar's values wait for a person's approval (D41): a shared account's key is not used. */
  held = false,
) {
  const id = answers['adapters.booking'];
  if (id !== 'booking.calcom' && id !== 'booking.calendly') return { ok: true, answers } as const;
  const account = withSharedAccount(answers, secrets, held);
  const own = new Map<string, Secret>();
  for (const [key, value] of account.secrets) if (key.startsWith(id + '.')) own.set(key.slice(id.length + 1), value);
  const settings =
    id === 'booking.calcom'
      ? { baseUrl: account.answers[id + '.baseUrl'], allowPrivate: account.answers[id + '.allowPrivate'] }
      : { plan: answers[id + '.plan'] };
  const unavailable = {
    ok: false,
    reason: 'Cannot check booking events. Check the booking credentials and connection.',
  } as const;
  let adapter: BookingAdapter;
  let events: BookingEventType[];
  try {
    adapter = (await registry.get(id)?.create(heldInMemory(slug, slug, own), settings)) as BookingAdapter;
    events = (await adapter.eventTypes(AbortSignal.timeout(15000))).filter((e) => /^[!-~]{1,128}$/.test(e.id));
  } catch {
    return unavailable;
  }
  if (!events.length) return { ok: false, reason: 'No usable booking events found on this account.' } as const;
  let selected = answers['booking.event_type'];
  if (prompt) {
    const choices = events.map(
      (e, i) =>
        String(i + 1) + ' · ' + e.slug.replace(/[^a-zA-Z0-9_-]/g, ' ').slice(0, 80) + ' · ' + e.lengthMinutes + ' min',
    );
    const choice = await prompt.ask(
      { name: 'booking.event_type', label: 'Event to offer', kind: 'choice', choices, required: true },
      (value) => (choices.includes(String(value)) ? undefined : 'Choose a listed event.'),
    );
    selected = events[choices.indexOf(String(choice))]?.id;
  }
  if (!events.some((e) => e.id === selected))
    return { ok: false, reason: 'Set booking.event_type to an event ID or URI listed on this account.' } as const;
  try {
    const checked = await adapter.checkEventType?.(String(selected), AbortSignal.timeout(15000));
    if (checked && !checked.ok) return { ok: false, reason: checked.reason } as const;
    return { ok: true, answers: { ...answers, 'booking.event_type': selected } } as const;
  } catch {
    return unavailable;
  }
}
