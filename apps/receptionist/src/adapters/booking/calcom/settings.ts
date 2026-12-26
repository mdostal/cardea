// Settings and URL validation for `booking.calcom` (d4-booking-contract, D49).
import { z } from 'zod';
import { BookingError, type BookingErrorReason } from '../../../contracts/booking.js';
import { CalendarReadError } from '../../../contracts/calendar.js';
import { parseFeedUrl } from '../../calendar/ics-feed/index.js';

export const BOOKING_CALCOM_ID = 'booking.calcom';
export const BOOKING_CALCOM_API_KEY_SECRET = 'API_KEY';
export const BOOKING_CALCOM_BASE_URL_FIELD = 'baseUrl';
export const BOOKING_CALCOM_PRIVATE_FIELD = 'allowPrivate';
export const BOOKING_CALCOM_DEFAULT_BASE_URL = 'https://api.cal.com';

export const CALCOM_SCHEDULES_VERSION = '2024-06-11';
export const CALCOM_SLOTS_VERSION = '2024-09-04';
export const CALCOM_BOOKINGS_CREATE_VERSION = '2026-02-25';
export const CALCOM_PRIVATE_LINKS_VERSION = '2024-09-04';
export const CALCOM_EVENT_TYPES_VERSION = '2024-06-14';
export const CALCOM_BOOKINGS_CANCEL_VERSION = '2024-08-13';
export const CALCOM_RESCHEDULE_VERSION = '2026-02-25';

export const BookingCalcomSettingsSchema = z.strictObject({
  /** Optional base address for a self-hosted Cal.com instance; defaults to https://api.cal.com. */
  baseUrl: z.string().optional(),
  /** True only when the operator explicitly confirmed a private or loopback address in the wizard. */
  allowPrivate: z.boolean().optional(),
});
export type BookingCalcomSettings = z.infer<typeof BookingCalcomSettingsSchema>;

export function parseBookingCalcomBaseUrl(settings: Pick<BookingCalcomSettings, 'baseUrl' | 'allowPrivate'>): URL {
  const raw = settings.baseUrl?.trim();
  const target = raw && raw.length > 0 ? raw : BOOKING_CALCOM_DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = parseFeedUrl(target, { allowPrivate: settings.allowPrivate });
  } catch (error) {
    if (error instanceof CalendarReadError) {
      if (error.reason === 'private_address') throw new BookingError('private_address');
      throw new BookingError('insecure_url');
    }
    throw new BookingError('insecure_url');
  }
  if (url.username !== '' || url.password !== '') throw new BookingError('insecure_url');
  url.search = '';
  url.hash = '';
  return url;
}

export function bookingCalcomAddressProblem(settings: BookingCalcomSettings): BookingErrorReason | undefined {
  try {
    parseBookingCalcomBaseUrl(settings);
    return undefined;
  } catch (error) {
    return error instanceof BookingError ? error.reason : 'insecure_url';
  }
}
