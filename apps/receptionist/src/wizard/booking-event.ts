import type { Answers, Registry, Secret } from '@cardea/conversation';
import type { BookingAdapter } from '../contracts/booking.js';
import { heldInMemory } from './booking-google.js';
import type { CoreWizardStep } from './plan.js';
import type { WizardPrompter } from './runner.js';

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
      suggested: Intl.DateTimeFormat().resolvedOptions().timeZone,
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

export function bookingChoice(answers: Answers) {
  if (!answers['booking.event_type']) return undefined;
  return {
    event_type: String(answers['booking.event_type']),
    time_zone: String(answers['booking.time_zone']),
    mode: 'hold' as const,
  };
}

export async function checkBookingEvent(
  registry: Registry,
  answers: Answers,
  secrets: ReadonlyMap<string, Secret>,
  slug: string,
  prompt?: WizardPrompter,
) {
  const id = answers['adapters.booking'];
  if (id !== 'booking.calcom' && id !== 'booking.calendly') return { ok: true, answers } as const;
  const own = new Map<string, Secret>();
  for (const [key, value] of secrets) if (key.startsWith(id + '.')) own.set(key.slice(id.length + 1), value);
  const settings =
    id === 'booking.calcom'
      ? { baseUrl: answers[id + '.baseUrl'], allowPrivate: answers[id + '.allowPrivate'] }
      : { plan: answers[id + '.plan'] };
  try {
    const adapter = (await registry.get(id)?.create(heldInMemory(slug, slug, own), settings)) as BookingAdapter;
    const signal = AbortSignal.timeout(15000);
    const events = (await adapter.eventTypes(signal)).filter((e) => /^[!-~]{1,128}$/.test(e.id));
    if (!events.length) return { ok: false, reason: 'No usable booking events found on this account.' } as const;
    let selected = answers['booking.event_type'];
    if (prompt) {
      const choices = events.map(
        (e, i) =>
          String(i + 1) +
          ' · ' +
          e.slug.replace(/[^a-zA-Z0-9_-]/g, ' ').slice(0, 80) +
          ' · ' +
          e.lengthMinutes +
          ' min',
      );
      const choice = await prompt.ask(
        { name: 'booking.event_type', label: 'Event to offer', kind: 'choice', choices, required: true },
        (value) => (choices.includes(String(value)) ? undefined : 'Choose a listed event.'),
      );
      selected = events[choices.indexOf(String(choice))]?.id;
    }
    if (!events.some((e) => e.id === selected))
      return { ok: false, reason: 'Set booking.event_type to an event ID or URI listed on this account.' } as const;
    const checked = await adapter.checkEventType?.(String(selected), signal);
    if (checked && !checked.ok) return { ok: false, reason: checked.reason } as const;
    return { ok: true, answers: { ...answers, 'booking.event_type': selected } } as const;
  } catch {
    return { ok: false, reason: 'Cannot check booking events. Check the booking credentials and connection.' } as const;
  }
}
