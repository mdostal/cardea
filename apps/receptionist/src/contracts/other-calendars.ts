// What a calendar adapter offers beside its own calendar (PANT-3758): the further calendars its connected
// account can see, and one of them read by id. Read only, like the calendar contract. An adapter without it
// keeps reading its one calendar. Names and every text of an event are data from outside.
import type { CalendarEvent, CalendarOption, CalendarWindow } from './calendar.js';

export interface OtherCalendarEvent {
  event: CalendarEvent;
  /** One of a series: it keeps its original start when it moves. A single event that moves gets a new one. */
  series: boolean;
}

export interface OtherCalendarRead {
  events: OtherCalendarEvent[];
  /** False when a page or an event could not be read: then nothing that is missing counts as gone. */
  complete: boolean;
}

export interface OtherCalendars {
  /** The calendars of the account whose events it may read. Throws `CalendarListNotAllowedError`. */
  list(signal: AbortSignal): Promise<CalendarOption[]>;
  /** The whole window of one calendar. Throws a `CalendarReadError`, as the calendar itself does. */
  read(calendar: string, window: CalendarWindow, signal: AbortSignal): Promise<OtherCalendarRead>;
}

/** The permission the account gave reads events only, and not which calendars there are. */
export class CalendarListNotAllowedError extends Error {
  override name = 'CalendarListNotAllowedError';
  constructor() {
    super('The permission Cardea was given does not let it see which calendars the account has.');
  }
}

/** The further calendars of a calendar adapter's instance, when it offers them. */
export function otherCalendarsOf(instance: unknown): OtherCalendars | undefined {
  const others = (instance as { others?: Partial<OtherCalendars> } | null | undefined)?.others;
  return typeof others?.list === 'function' && typeof others.read === 'function'
    ? (others as OtherCalendars)
    : undefined;
}
