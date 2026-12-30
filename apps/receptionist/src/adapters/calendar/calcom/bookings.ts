// From Cal.com v2 bookings to the `calendar` contract (d4-calendar-calcom, D4.3).
// Pure: JSON in, `CalendarEvent` out. Every text field is untrusted data from outside.
import { z } from 'zod';
import type {
  CalendarAddress,
  CalendarAnswer,
  CalendarConferenceEntry,
  CalendarEvent,
  CalendarEventStatus,
} from '../../../contracts/calendar.js';

const PersonSchema = z.object({
  email: z.string().min(1).optional(),
  displayEmail: z.string().min(1).optional(),
});

const CalcomStatusSchema = z.enum(['accepted', 'pending', 'awaiting_host', 'cancelled', 'rejected']);
type CalcomStatus = z.infer<typeof CalcomStatusSchema>;

const CalcomBookingSchema = z.object({
  uid: z.string().min(1),
  icsUid: z.string().min(1).nullish(),
  title: z.string().default(''),
  description: z.string().nullish(),
  location: z.string().nullish(),
  meetingUrl: z.string().nullish(),
  status: CalcomStatusSchema,
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  hosts: z.array(z.unknown()).default([]),
  attendees: z.array(z.unknown()).default([]),
  guests: z.array(z.string().min(1)).optional(),
  rescheduledFromUid: z.string().min(1).nullish(),
  rescheduledToUid: z.string().min(1).nullish(),
});

const PaginationSchema = z.object({
  nextCursor: z.string().min(1).nullable(),
  hasMore: z.boolean(),
});

/** One page of `GET /v2/bookings` (cal-api-version: 2026-05-01). */
export const BookingsPageSchema = z.object({
  status: z.literal('success'),
  data: z.array(z.unknown()),
  pagination: PaginationSchema,
});

const STATUS_MAP: Record<CalcomStatus, CalendarEventStatus> = {
  accepted: 'confirmed',
  pending: 'tentative',
  awaiting_host: 'tentative',
  cancelled: 'cancelled',
  rejected: 'cancelled',
};

/**
 * What the host said (PANT-4248). A booking that is `accepted` may have been confirmed by the booking page alone, so
 * it is no answer of theirs. Cal.com has no mark for a private booking either.
 */
const ANSWERS: Partial<Record<CalcomStatus, CalendarAnswer>> = {
  pending: 'unanswered',
  awaiting_host: 'unanswered',
  rejected: 'declined',
};

const instant = (time: string): string => new Date(time).toISOString();

function emailOf(person: unknown): string | undefined {
  const parsed = PersonSchema.safeParse(person);
  if (!parsed.success) return undefined;
  return parsed.data.email ?? parsed.data.displayEmail;
}

function isWebAddress(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function conferenceOf(location: string, meetingUrl: string | null | undefined): CalendarConferenceEntry[] {
  const trimmedLocation = location.trim();
  if (trimmedLocation.length > 0 && isWebAddress(trimmedLocation)) {
    return [{ kind: 'link', value: trimmedLocation }];
  }
  const trimmedUrl = meetingUrl?.trim() ?? '';
  if (trimmedUrl.length > 0 && isWebAddress(trimmedUrl)) {
    return [{ kind: 'link', value: trimmedUrl }];
  }
  return [];
}

function uniqueAddresses(raw: readonly string[]): CalendarAddress[] {
  const seen = new Set<string>();
  const out: CalendarAddress[] = [];
  for (const addr of raw) {
    const key = addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ address: addr });
  }
  return out;
}

/**
 * Maps one Cal.com booking to a `CalendarEvent`, or `'skipped'` if it cannot be parsed.
 * Hosts' addresses are included in `attendees` so `meetings.select: attendee` works.
 * A rescheduled booking has a new `uid` and `rescheduledFromUid`; the old booking is cancelled
 * and the new one is a new occurrence.
 */
export function bookingToEvent(given: unknown): CalendarEvent | 'skipped' {
  const parsed = CalcomBookingSchema.safeParse(given);
  if (!parsed.success) return 'skipped';
  const booking = parsed.data;
  const hostEmails = booking.hosts.flatMap((h) => {
    const email = emailOf(h);
    return email === undefined ? [] : [email];
  });
  const attendeeEmails = booking.attendees.flatMap((a) => {
    const email = emailOf(a);
    return email === undefined ? [] : [email];
  });
  const guestEmails = booking.guests ?? [];
  const allAttendees = uniqueAddresses([...attendeeEmails, ...hostEmails, ...guestEmails]);
  const organiser = hostEmails[0] !== undefined ? { address: hostEmails[0] } : undefined;
  const location = booking.location ?? '';
  const conference = conferenceOf(location, booking.meetingUrl);
  const answer = ANSWERS[booking.status];
  const start = instant(booking.start);
  const end = instant(booking.end);

  return {
    uid: booking.icsUid ?? booking.uid,
    originalStart: start,
    start,
    end,
    status: STATUS_MAP[booking.status],
    sequence: 0,
    ...(organiser === undefined ? {} : { organiser }),
    attendees: allAttendees,
    text: {
      summary: booking.title,
      description: booking.description ?? '',
      location,
    },
    ...(conference.length === 0 ? {} : { conference }),
    ...(answer === undefined ? {} : { answer }),
  };
}
