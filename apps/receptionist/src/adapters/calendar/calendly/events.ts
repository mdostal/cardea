// Pure JSON -> CalendarEvent mapping for `calendar.calendly` (d4-calendar-calendly, D4.9).
import { z } from 'zod';
import type { CalendarAddress, CalendarConferenceEntry, CalendarEvent } from '../../../contracts/calendar.js';

export const CalendlyUserSchema = z.object({
  resource: z.object({
    uri: z.string().min(1),
  }),
});

const CalendlyLocationSchema = z.object({
  type: z.string().optional(),
  location: z.string().nullish(),
  join_url: z.string().nullish(),
  status: z.string().nullish(),
});

const CalendlyMembershipSchema = z.object({
  user_email: z.string().min(1).optional(),
});

export const CalendlyEventSchema = z.object({
  uri: z.string().min(1),
  name: z.string().default(''),
  status: z.enum(['active', 'canceled']),
  start_time: z.iso.datetime({ offset: true }),
  end_time: z.iso.datetime({ offset: true }),
  location: CalendlyLocationSchema.nullish(),
  event_memberships: z.array(z.unknown()).default([]),
  meeting_notes_plain: z.string().nullish(),
  notes: z.string().nullish(),
});
export type CalendlyEvent = z.infer<typeof CalendlyEventSchema>;

export const CalendlyEventsPageSchema = z.object({
  collection: z.array(z.unknown()).default([]),
  pagination: z
    .object({
      next_page_token: z.string().min(1).nullish(),
    })
    .optional(),
});

const CalendlyInviteeSchema = z.object({
  email: z.string().min(1),
  name: z.string().optional(),
  status: z.string().optional(),
});

export const CalendlyInviteesPageSchema = z.object({
  collection: z.array(z.unknown()).default([]),
  pagination: z
    .object({
      next_page_token: z.string().min(1).nullish(),
    })
    .optional(),
});

const SAFE_UUID = /^[A-Za-z0-9._-]+$/;

/** Extracts the last path segment of a Calendly event URI as its uid. */
export function uuidOf(uri: string): string | undefined {
  const trimmed = uri.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  const segment = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  return segment.length > 0 && SAFE_UUID.test(segment) ? segment : undefined;
}

const instant = (time: string): string => new Date(time).toISOString();

const PHONE_LOCATION_TYPES = new Set(['inbound_call', 'outbound_call', 'phone']);

function conferenceOf(location: CalendlyEvent['location']): CalendarConferenceEntry[] {
  if (!location) return [];
  const entries: CalendarConferenceEntry[] = [];
  // A join link exists only once its status is `pushed`; until then it is omitted and found at the next read.
  if (location.status === 'pushed' && typeof location.join_url === 'string' && location.join_url.length > 0) {
    entries.push({ kind: 'link', value: location.join_url });
  }
  if (
    typeof location.type === 'string' &&
    PHONE_LOCATION_TYPES.has(location.type) &&
    typeof location.location === 'string' &&
    location.location.trim().length > 0
  ) {
    entries.push({ kind: 'phone', value: location.location.trim() });
  }
  return entries;
}

/** Extracts valid invitee email addresses from a Calendly invitees page collection. */
export function inviteeEmailsOf(collection: readonly unknown[]): string[] {
  const emails: string[] = [];
  for (const item of collection) {
    const parsed = CalendlyInviteeSchema.safeParse(item);
    if (parsed.success) emails.push(parsed.data.email);
  }
  return emails;
}

function deduplicateAddresses(emails: readonly string[]): CalendarAddress[] {
  const seen = new Set<string>();
  const out: CalendarAddress[] = [];
  for (const raw of emails) {
    const key = raw.trim().toLowerCase();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push({ address: raw.trim() });
  }
  return out;
}

/**
 * Calendly says neither whether the host agreed to a booking nor whether it is private, so `answer` and `private`
 * stay unset (PANT-4248).
 *
 * Maps a parsed Calendly scheduled event + its invitee emails to the read-only `CalendarEvent` contract.
 */
export function eventOf(raw: CalendlyEvent, inviteeEmails: readonly string[]): CalendarEvent | 'skipped' {
  const uid = uuidOf(raw.uri);
  if (uid === undefined) return 'skipped';

  const memberEmails: string[] = [];
  for (const item of raw.event_memberships) {
    const parsed = CalendlyMembershipSchema.safeParse(item);
    if (parsed.success && parsed.data.user_email !== undefined) {
      memberEmails.push(parsed.data.user_email);
    }
  }

  const start = instant(raw.start_time);
  const end = instant(raw.end_time);
  const conference = conferenceOf(raw.location);
  const attendees = deduplicateAddresses([...memberEmails, ...inviteeEmails]);
  const organiser = memberEmails[0] !== undefined ? { address: memberEmails[0] } : undefined;
  const description = raw.meeting_notes_plain ?? raw.notes ?? '';
  const location = raw.location?.location ?? '';

  return {
    uid,
    originalStart: start,
    start,
    end,
    status: raw.status === 'active' ? 'confirmed' : 'cancelled',
    sequence: 0,
    ...(organiser === undefined ? {} : { organiser }),
    attendees,
    text: {
      summary: raw.name,
      description,
      location,
    },
    ...(conference.length === 0 ? {} : { conference }),
  };
}
