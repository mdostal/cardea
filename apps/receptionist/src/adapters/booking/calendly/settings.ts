// Settings and constants for `booking.calendly` (d4-booking-calendly, D49).
import { z } from 'zod';

export const BOOKING_CALENDLY_ID = 'booking.calendly';
export const BOOKING_CALENDLY_TOKEN_SECRET = 'PERSONAL_ACCESS_TOKEN';
export const BOOKING_CALENDLY_DEFAULT_BASE_URL = 'https://api.calendly.com';
export const BOOKING_CALENDLY_PLAN_FIELD = 'plan';

/** Scopes required on the Calendly personal access token for booking. */
export const BOOKING_CALENDLY_REQUIRED_SCOPES = [
  'event_types:read',
  'scheduled_events:write',
  'scheduling_links:write',
] as const;
export type BookingCalendlyScope = (typeof BOOKING_CALENDLY_REQUIRED_SCOPES)[number];

/** Calendly free plan allows five bookings a day; a sixth becomes a held request. */
export const BOOKING_CALENDLY_FREE_DAILY_LIMIT = 5;

/** `GET /event_type_available_times` accepts a window of at most 31 days. */
export const BOOKING_CALENDLY_MAX_WINDOW_DAYS = 31;

/** Unused one-use scheduling links end after 90 days. */
export const BOOKING_CALENDLY_LINK_TTL_DAYS = 90;

export const BookingCalendlySettingsSchema = z.strictObject({
  /** Calendly plan tier; defaults to `free` (5 bookings/day cap). */
  plan: z.enum(['free', 'paid']).optional(),
});
export type BookingCalendlySettings = z.infer<typeof BookingCalendlySettingsSchema>;
