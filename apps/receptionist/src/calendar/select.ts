// Invitation selection rule (j3-calendar-contract-ics, plan section 4.5, J3.19; PANT-3220).
//
// `meetings.select` is `attendee` (default: only events where `meetings.invite_address` is an
// attendee) or `every_event` (for a calendar that is the receptionist's own). An event that is not
// selected is dropped here before anything is stored, logged or published.
//
// An event this receptionist booked itself is kept whatever `select` says (booked means joined): its
// private mark names this receptionist, and its id is one this receptionist's own booking store holds.
// The mark alone is never enough, since anyone with access to the calendar could write one.
import type { CalendarEvent } from '../contracts/calendar.js';

export type CalendarSelectMode = 'attendee' | 'every_event';

export interface CalendarSelectOptions {
  select: CalendarSelectMode;
  inviteAddress?: string;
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
 * Filters calendar events down to invitations for this receptionist.
 * Pure, silent: never logs, stores or mutates events. Unselected events are dropped immediately.
 */
export function selectInvitations(events: readonly CalendarEvent[], options: CalendarSelectOptions): CalendarEvent[] {
  if (options.select === 'every_event') {
    return [...events];
  }
  const target = options.inviteAddress ? normaliseCalendarAddress(options.inviteAddress) : '';
  return events.filter(
    (event) =>
      bookedHere(event, options) ||
      (target !== '' && event.attendees.some((attendee) => normaliseCalendarAddress(attendee.address) === target)),
  );
}
