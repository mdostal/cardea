// What is stored for `booking.google` (PANT-2726, S10.13, D69): the operator's own Google client, and
// the receptionist's own secondary calendar inside the shared concierge account. Bookings land only
// there, so one receptionist's meetings never block another's time.
import { z } from 'zod';
import { isCalendarId, isClientId, PRIMARY_CALENDAR } from '../../calendar/google/settings.js';

export const BOOKING_GOOGLE_ID = 'booking.google';
export const BOOKING_GOOGLE_CLIENT_FIELD = 'clientId';
export const BOOKING_GOOGLE_CALENDAR_FIELD = 'calendar';
export const BOOKING_GOOGLE_SLOT_FIELD = 'slotMinutes';
export const BOOKING_GOOGLE_ACCOUNT_FIELD = 'account';
export const BOOKING_GOOGLE_CLIENT_SECRET = 'CLIENT_SECRET';
/** The permission to manage calendars, given in the browser during setup. */
export const BOOKING_GOOGLE_GRANT_FIELD = 'REFRESH_TOKEN';
/**
 * The calendar Cardea made in the concierge account after Google's consent in the browser (PANT-3414), under its
 * key in the answers. An approval's answers are fixed when it is asked, so it comes beside the protected values.
 */
export const BOOKING_GOOGLE_MADE_CALENDAR = `${BOOKING_GOOGLE_ID}.${BOOKING_GOOGLE_CALENDAR_FIELD}`;

export const BOOKING_GOOGLE_DEFAULT_SLOT_MINUTES = 30;

/** A secondary calendar of the concierge account: a calendar id, never the account's own `primary`. */
export const isSecondaryCalendarId = (value: string): boolean => value !== PRIMARY_CALENDAR && isCalendarId(value);

/** A whole number of minutes between 5 and 240, or blank for the default. */
export function slotMinutesProblem(raw: unknown): string | undefined {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;
  const n = Number(text);
  return Number.isInteger(n) && n >= 5 && n <= 240 ? undefined : 'must be a whole number of minutes from 5 to 240.';
}

// The concierge account itself: one address, lower case, without a plus tag (D69).
const ACCOUNT = /^[a-z0-9.!#$%&'*/=?^_`{|}~-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;

/** The concierge account's own address, lower case and without a + tag. */
export const isConciergeAccount = (value: string): boolean => value.length <= 254 && ACCOUNT.test(value);

export const BookingGoogleSettingsSchema = z.strictObject({
  /** The operator's own client id. It names the app and is no secret. */
  clientId: z.string().refine(isClientId, 'must end with .apps.googleusercontent.com'),
  /** This receptionist's own secondary calendar in the concierge account. */
  calendar: z.string().refine(isSecondaryCalendarId, 'must be the id of a secondary calendar, not primary'),
  /** Length of a meeting the receptionist offers, in minutes. */
  slotMinutes: z.number().int().min(5).max(240).optional(),
  /**
   * The concierge account's own address (PANT-3220). This receptionist's plus address in it
   * (`account+<slug>@domain`, D69) is invited to each booking, so the meeting is on its own calendar.
   */
  account: z
    .string()
    .refine(isConciergeAccount, 'must be the account address in lower case, without a + tag')
    .optional(),
});
export type BookingGoogleSettings = z.infer<typeof BookingGoogleSettingsSchema>;
