// Which meeting type is offered (PANT-3418): the one chosen in `booking.event_type`, or else the provider's own
// single type. Google Calendar has one slot length and nothing to choose, so a receptionist that connects it
// books without a further setting; Cal.com and Calendly hold a choice of events and need one chosen.
import type { BookingAdapter } from '../contracts/booking.js';

/** The settings with `event_type` filled from the provider's single meeting type when none is chosen. */
export function withDefaultEventType<T extends { event_type?: string }>(
  settings: T,
  adapter: Pick<BookingAdapter, 'defaultEventType'> | undefined,
): T {
  if (settings.event_type || !adapter?.defaultEventType) return settings;
  return { ...settings, event_type: adapter.defaultEventType };
}

/** Said wherever booking is on but cannot offer a time: no meeting type is chosen, and the provider has none of its own. */
export const NO_EVENT_TYPE = 'It cannot book yet: no meeting type is chosen.';
