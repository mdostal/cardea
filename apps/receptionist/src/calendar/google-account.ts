// Which Google account a calendar id names.
import { isCalendarId, PRIMARY_CALENDAR } from '../adapters/calendar/google/settings.js';

/**
 * The account a Google calendar id names: an account's own calendar is known by the account's address;
 * `primary`, and the calendars Google names itself (secondary, imported, holidays), name none.
 */
export function googleAccountOf(calendar: unknown): string | undefined {
  const id = typeof calendar === 'string' ? calendar.trim().toLowerCase() : '';
  if (id === PRIMARY_CALENDAR || !isCalendarId(id) || /calendar\.google\.com$/.test(id)) return undefined;
  return id;
}
