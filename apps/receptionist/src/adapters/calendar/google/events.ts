// From the provider's events to the contract's (J3.62, J3.63). Pure: JSON in, calendar events out.
//
// An event is known by its `iCalUID` and the time it was first meant for, as in a feed of the same
// calendar, so changing the adapter keeps the meetings. Conference details become the contract's
// `conference` entries, unjudged: the invitation parser decides which hosts and numbers are used.
import { z } from 'zod';
import type { CalendarConferenceEntry, CalendarEvent } from '../../../contracts/calendar.js';
import { DIGIT_TEMPLATES } from '../../../meetings/invite/dial-in.js';
import { type InvitePlatform, recogniseLink } from '../../../meetings/invite/links.js';

const PersonSchema = z.object({ email: z.string().min(1) });
const TimeSchema = z.object({ dateTime: z.iso.datetime({ offset: true }).optional() });
const EntryPointSchema = z.object({
  entryPointType: z.string(),
  uri: z.string().min(1),
  pin: z.string().optional(),
  accessCode: z.string().optional(),
  meetingCode: z.string().optional(),
  passcode: z.string().optional(),
  password: z.string().optional(),
});
type EntryPoint = z.infer<typeof EntryPointSchema>;

/** The private properties Cardea writes on its own copy of an event it books (PANT-3220). */
export const CARDEA_BOOKING_PROPERTY = 'cardea_booking';
export const CARDEA_RECEPTIONIST_PROPERTY = 'cardea_receptionist';

const PrivateMarkSchema = z.object({
  [CARDEA_RECEPTIONIST_PROPERTY]: z.string().min(1).max(64),
  [CARDEA_BOOKING_PROPERTY]: z.string().min(1).max(200).optional(),
});

const GoogleEventSchema = z.object({
  id: z.string().min(1).max(1024).optional(),
  iCalUID: z.string().min(1),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).default('confirmed'),
  sequence: z.number().int().min(0).default(0),
  summary: z.string().default(''),
  description: z.string().default(''),
  location: z.string().default(''),
  start: TimeSchema,
  end: TimeSchema,
  originalStartTime: TimeSchema.optional(),
  // An organiser or a guest without an address is nobody who can be recognised.
  organizer: z.looseObject({}).optional(),
  attendees: z.array(z.unknown()).default([]),
  hangoutLink: z.string().min(1).optional(),
  conferenceData: z.object({ entryPoints: z.array(z.unknown()).default([]) }).optional(),
  // Only the private half: shared properties are written by whoever organised the event.
  extendedProperties: z.object({ private: z.unknown().optional() }).optional(),
});

/** One page of `events.list`. Each event is looked at on its own, so one that is odd hides no other. */
export const EventsPageSchema = z.object({
  items: z.array(z.unknown()).default([]),
  nextPageToken: z.string().min(1).optional(),
  nextSyncToken: z.string().min(1).optional(),
});

const address = (person: unknown) => {
  const { data } = PersonSchema.safeParse(person);
  return data === undefined ? [] : [{ address: data.email }];
};
const instant = (time: string): string => new Date(time).toISOString();
/** A code as it is dialled: digits only, or nothing when it holds letters. */
const code = (...given: (string | undefined)[]): string[] =>
  given.flatMap((one) => {
    const digits = (one ?? '').replace(/[\s#-]/g, '');
    return /^[0-9]+$/.test(digits) ? [digits] : [];
  });

/** What is dialled after the number. An address that already holds its digits after a pause keeps them. */
function digitsOf(entry: EntryPoint, platform: InvitePlatform): string | undefined {
  if (/[,;]/.test(entry.uri)) return undefined;
  const [id, passcode] = [
    ...new Set(code(entry.accessCode, entry.meetingCode, entry.pin, entry.passcode, entry.password)),
  ];
  return id === undefined ? undefined : DIGIT_TEMPLATES[platform](id, passcode);
}

function conferenceOf(given: readonly unknown[], hangoutLink: string | undefined): CalendarConferenceEntry[] {
  const entries = given.flatMap((one) => EntryPointSchema.safeParse(one).data ?? []);
  const links = entries.filter(({ entryPointType }) => entryPointType === 'video').map(({ uri }) => uri);
  if (links.length === 0 && hangoutLink !== undefined) links.push(hangoutLink);
  const platform = links.map(recogniseLink).find((link) => link !== undefined)?.platform ?? 'unknown';
  const phones = entries
    .filter(({ entryPointType }) => entryPointType === 'phone')
    .map((entry): CalendarConferenceEntry => {
      const digits = digitsOf(entry, platform);
      return { kind: 'phone', value: entry.uri, ...(digits === undefined ? {} : { digits }) };
    });
  return [...links.map((value): CalendarConferenceEntry => ({ kind: 'link', value })), ...phones];
}

/** What Cardea wrote on its own copy of the event, or nothing when it is not all there and well formed. */
function bookedOf(id: string | undefined, given: unknown): CalendarEvent['booked'] {
  const { data } = PrivateMarkSchema.safeParse(given);
  if (id === undefined || data === undefined) return undefined;
  const booking = data[CARDEA_BOOKING_PROPERTY];
  return { receptionist: data[CARDEA_RECEPTIONIST_PROPERTY], event: id, ...(booking === undefined ? {} : { booking }) };
}

/** Whether an event is one of a series: the provider names the time it was first meant for. */
export const isOfSeries = (given: unknown): boolean =>
  GoogleEventSchema.safeParse(given).data?.originalStartTime !== undefined;

/**
 * One event of the provider. `undefined` for an event of whole days, which no meeting is, and
 * `'skipped'` for one that cannot be read.
 */
export function eventOf(given: unknown): CalendarEvent | 'skipped' | undefined {
  const parsed = GoogleEventSchema.safeParse(given);
  if (!parsed.success) return 'skipped';
  const event = parsed.data;
  const { start, end } = event;
  if (start.dateTime === undefined || end.dateTime === undefined) return undefined;
  const conference = conferenceOf(event.conferenceData?.entryPoints ?? [], event.hangoutLink);
  const [organiser] = address(event.organizer);
  const booked = bookedOf(event.id, event.extendedProperties?.private);
  return {
    uid: event.iCalUID,
    originalStart: instant(event.originalStartTime?.dateTime ?? start.dateTime),
    start: instant(start.dateTime),
    end: instant(end.dateTime),
    status: event.status,
    sequence: event.sequence,
    ...(organiser === undefined ? {} : { organiser }),
    attendees: event.attendees.flatMap(address),
    text: { summary: event.summary, description: event.description, location: event.location },
    ...(conference.length === 0 ? {} : { conference }),
    ...(booked === undefined ? {} : { booked }),
  };
}
