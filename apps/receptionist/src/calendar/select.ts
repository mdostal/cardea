// Invitation selection rule (j3-calendar-contract-ics, plan section 4.5, J3.19; PANT-3220).
//
// `meetings.select` is `attendee` (default: only events where `meetings.invite_address` is an
// attendee) or `every_event`: also those the calendar's own person made or accepted, and those of an
// organiser the operator trusts. Whoever puts an event on the calendar sends nobody anywhere by that
// alone (PANT-4248). An event that is not selected is dropped here before anything is stored, logged
// or published.
//
// An event this receptionist booked itself is kept whatever `select` says (booked means joined): its
// private mark names this receptionist, and its id is one this receptionist's own booking store holds.
// The mark alone is never enough, since anyone with access to the calendar could write one.
import type { CalendarEvent } from '../contracts/calendar.js';

export type CalendarSelectMode = 'attendee' | 'every_event';

export interface CalendarSelectOptions {
  select: CalendarSelectMode;
  inviteAddress?: string;
  /** `meetings.trusted_organisers`; read only for `every_event`. */
  trusted?: readonly string[];
  /** This receptionist's slug: the receptionist a booked event's mark must name. */
  receptionist?: string;
  /** The provider's ids of the events this receptionist's own booking store holds as booked. */
  booked?: ReadonlySet<string>;
}

/** Normalises a calendar/email address for case-insensitive comparison. */
export function normaliseCalendarAddress(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
}

/** Whether this receptionist booked the event: the mark names it and its own booking store holds the event. */
export function bookedHere(event: CalendarEvent, options: Pick<CalendarSelectOptions, 'receptionist' | 'booked'>) {
  const mark = event.booked;
  return (
    mark !== undefined &&
    options.receptionist !== undefined &&
    mark.receptionist === options.receptionist &&
    options.booked?.has(mark.event) === true
  );
}

/**
 * Whether the calendar's own person wants to be there, or somebody the operator trusts asks. A calendar feed does
 * not say what was answered; there an event with no organiser and no guests is an entry somebody made for themselves.
 */
function theirs({ answer, organiser, attendees }: CalendarEvent, trusted: readonly string[]): boolean {
  if (answer === 'organised' || answer === 'accepted') return true;
  if (answer === 'declined') return false;
  if (organiser === undefined) return answer === undefined && attendees.length === 0;
  const address = normaliseCalendarAddress(organiser.address);
  return trusted.some((one) => normaliseCalendarAddress(one) === address);
}

/**
 * Filters calendar events down to invitations for this receptionist.
 * Pure, silent: never logs, stores or mutates events. Unselected events are dropped immediately.
 */
export function selectInvitations(events: readonly CalendarEvent[], options: CalendarSelectOptions): CalendarEvent[] {
  const target = options.inviteAddress ? normaliseCalendarAddress(options.inviteAddress) : '';
  return events.filter(
    (event) =>
      bookedHere(event, options) ||
      (options.select === 'every_event' && theirs(event, options.trusted ?? [])) ||
      (target !== '' && event.attendees.some((attendee) => normaliseCalendarAddress(attendee.address) === target)),
  );
}
