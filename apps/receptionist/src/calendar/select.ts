// Invitation selection rule (j3-calendar-contract-ics, plan section 4.5, J3.19).
//
// `meetings.select` is `attendee` (default: only events where `meetings.invite_address` is an
// attendee) or `every_event` (for a calendar that is the receptionist's own). An event that is not
// selected is dropped here before anything is stored, logged or published.
import type { CalendarEvent } from '../contracts/calendar.js';

export type CalendarSelectMode = 'attendee' | 'every_event';

export interface CalendarSelectOptions {
  select: CalendarSelectMode;
  inviteAddress?: string;
}

/** Normalises a calendar/email address for case-insensitive comparison. */
export function normaliseCalendarAddress(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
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
  if (target === '') {
    return [];
  }
  return events.filter((event) =>
    event.attendees.some((attendee) => normaliseCalendarAddress(attendee.address) === target),
  );
}
