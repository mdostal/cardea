// What is stored for `calendar.google`, and the two addresses of the provider it talks to (j3-calendar-google).
import { z } from 'zod';

export const CALENDAR_GOOGLE_ID = 'calendar.google';
export const GOOGLE_CLIENT_FIELD = 'clientId';
export const GOOGLE_CALENDAR_FIELD = 'calendar';
export const GOOGLE_CLIENT_SECRET = 'CLIENT_SECRET';

/** The account's own calendar, in the provider's words. */
export const PRIMARY_CALENDAR = 'primary';

/** Reading events, and nothing wider: not the list of calendars, not a write. */
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
/** Shared concierge scope: read primary invites, provision secondary calendars, check free/busy, and write bookings. */
export const GOOGLE_CONCIERGE_SCOPE = 'https://www.googleapis.com/auth/calendar';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_CALENDARS_URL = 'https://www.googleapis.com/calendar/v3/calendars/';
export const GOOGLE_CALENDARS_CREATE_URL = 'https://www.googleapis.com/calendar/v3/calendars';
export const GOOGLE_CALENDAR_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';
export const GOOGLE_FREEBUSY_URL = 'https://www.googleapis.com/calendar/v3/freeBusy';

const CLIENT_ID = /^[0-9a-z-]{1,120}\.apps\.googleusercontent\.com$/i;
// An address, or the id of a secondary calendar, which looks like one. It becomes one part of a path.
const CALENDAR = /^[^\s/?#@]{1,200}@[^\s/?#@]{1,200}$/;

export const isClientId = (value: string): boolean => CLIENT_ID.test(value);
export const isCalendarId = (value: string): boolean => value === PRIMARY_CALENDAR || CALENDAR.test(value);

export const GoogleCalendarSettingsSchema = z.strictObject({
  /** The operator's own client id. It names the app and is no secret. */
  clientId: z.string().refine(isClientId, 'must end with .apps.googleusercontent.com'),
  /** `primary`, or the id of another calendar of the account. */
  calendar: z.string().refine(isCalendarId, 'must be primary or a calendar id').default(PRIMARY_CALENDAR),
});
export type GoogleCalendarSettings = z.infer<typeof GoogleCalendarSettingsSchema>;
