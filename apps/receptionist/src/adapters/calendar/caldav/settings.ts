// What is stored for `calendar.caldav`, and which server address can be used (J3.53, J3.55, J3.56).
import { z } from 'zod';
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';
import { parseFeedUrl } from '../ics-feed/index.js';

export const CALENDAR_CALDAV_ID = 'calendar.caldav';
export const CALDAV_SERVER_FIELD = 'server';
/** Set only by a person at the prompt; see wizard/calendar-read.ts. */
export const CALDAV_PRIVATE_FIELD = 'allowPrivate';
export const CALDAV_USER_SECRET = 'USERNAME';
export const CALDAV_PASSWORD_SECRET = 'PASSWORD';

export const CaldavSettingsSchema = z.strictObject({
  /** The server's https address, without a name or a password in it. */
  server: z.string().min(1),
  /** True only when the operator explicitly confirmed a private or loopback address in the wizard. */
  allowPrivate: z.boolean().optional(),
  /** Default IANA time zone for floating-time events (defaults to UTC). */
  defaultTimeZone: z.string().min(1).optional(),
});
export type CaldavSettings = z.infer<typeof CaldavSettingsSchema>;

/**
 * The address everything is asked of. Throws `CalendarReadError` with a fixed reason: an address that
 * is not https, is private without a person's yes, or carries a name or password.
 */
export function parseServerUrl(settings: Pick<CaldavSettings, 'server' | 'allowPrivate'>): URL {
  const url = parseFeedUrl(settings.server, { allowPrivate: settings.allowPrivate });
  if (url.username !== '' || url.password !== '') throw new CalendarReadError('insecure_url');
  url.search = '';
  url.hash = '';
  return url;
}

/** Why the stored address cannot be used, or undefined when it can. Nothing is asked of the server. */
export function caldavAddressProblem(settings: CaldavSettings): CalendarErrorReason | undefined {
  try {
    parseServerUrl(settings);
    return undefined;
  } catch (error) {
    return error instanceof CalendarReadError ? error.reason : 'insecure_url';
  }
}
