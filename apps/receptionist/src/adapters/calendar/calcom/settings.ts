// What is stored for `calendar.calcom`, and which server address can be used (d4-calendar-calcom, D49).
import { z } from 'zod';
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';
import { parseFeedUrl } from '../ics-feed/index.js';

export const CALENDAR_CALCOM_ID = 'calendar.calcom';
export const CALCOM_API_KEY_SECRET = 'API_KEY';
export const CALCOM_BASE_URL_FIELD = 'baseUrl';
/** Set only by a person at the prompt; see wizard/calendar-read.ts. */
export const CALCOM_PRIVATE_FIELD = 'allowPrivate';

export const CALCOM_DEFAULT_BASE_URL = 'https://api.cal.com';
/** Version header required by `GET /v2/bookings` (checked against https://cal.com/docs/api-reference/v2). */
export const CALCOM_API_VERSION = '2026-05-01';

export const CalcomSettingsSchema = z.strictObject({
  /** Optional base address for a self-hosted Cal.com instance; defaults to https://api.cal.com. */
  baseUrl: z.string().optional(),
  /** True only when the operator explicitly confirmed a private or loopback address in the wizard. */
  allowPrivate: z.boolean().optional(),
});
export type CalcomSettings = z.infer<typeof CalcomSettingsSchema>;

/**
 * Resolves the Cal.com API base URL. Throws `CalendarReadError` with a fixed reason:
 * an address that is not https, is private without a person's yes, or carries a name or password.
 */
export function parseCalcomBaseUrl(settings: Pick<CalcomSettings, 'baseUrl' | 'allowPrivate'>): URL {
  const raw = settings.baseUrl?.trim();
  const target = raw && raw.length > 0 ? raw : CALCOM_DEFAULT_BASE_URL;
  const url = parseFeedUrl(target, { allowPrivate: settings.allowPrivate });
  if (url.username !== '' || url.password !== '') throw new CalendarReadError('insecure_url');
  url.search = '';
  url.hash = '';
  return url;
}

/** Why the stored base address cannot be used, or undefined when it can. Nothing is asked of the server. */
export function calcomAddressProblem(settings: CalcomSettings): CalendarErrorReason | undefined {
  try {
    parseCalcomBaseUrl(settings);
    return undefined;
  } catch (error) {
    return error instanceof CalendarReadError ? error.reason : 'insecure_url';
  }
}
