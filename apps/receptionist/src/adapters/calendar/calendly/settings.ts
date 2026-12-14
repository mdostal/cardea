// Settings and constants for `calendar.calendly` (d4-calendar-calendly, D49).
import { z } from 'zod';

export const CALENDAR_CALENDLY_ID = 'calendar.calendly';
export const CALENDLY_TOKEN_SECRET = 'PERSONAL_ACCESS_TOKEN';
export const CALENDLY_API_BASE_URL = 'https://api.calendly.com';

/** The two read-only scopes required on the personal access token. */
export const CALENDLY_REQUIRED_SCOPES = ['users:read', 'scheduled_events:read'] as const;
export type CalendlyScope = (typeof CALENDLY_REQUIRED_SCOPES)[number];

export const CalendlySettingsSchema = z.strictObject({});
export type CalendlySettings = z.infer<typeof CalendlySettingsSchema>;
