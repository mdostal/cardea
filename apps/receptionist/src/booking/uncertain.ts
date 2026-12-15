// Whether a booking that failed may have been made all the same.
import { BookingError, type BookingErrorReason } from '../contracts/booking.js';

/** The provider said no, or was never asked. After any other failure the booking may exist there. */
const NOT_BOOKED: ReadonlySet<BookingErrorReason> = new Set([
  'slot_taken',
  'redirect_blocked',
  'insecure_url',
  'private_address',
  'missing_secret',
  'unauthorised',
  'invalid_request',
  'not_found',
]);

export function mayBeBooked(error: unknown): boolean {
  return !(error instanceof BookingError && NOT_BOOKED.has(error.reason));
}
