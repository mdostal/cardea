// The read half of the `calendar` capability contract (j3-calendar-contract-ics, plan section 4.5, D17, D24).
//
// Read only: no write method exists on this contract. Cardea never accepts, declines, creates or
// edits calendar events. Every text field (`summary`, `description`, `location`, `organiser`,
// `attendees`) is untrusted data from outside.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';

/** Status of one calendar event occurrence. */
export const CalendarEventStatusSchema = z.enum(['confirmed', 'tentative', 'cancelled']);
export type CalendarEventStatus = z.infer<typeof CalendarEventStatusSchema>;

/** An email or calendar address on an event (untrusted data). */
export const CalendarAddressSchema = z.strictObject({
  address: z.string().min(1),
  /** This guest said that they do not come; absent where they did not, or the calendar does not say. */
  declined: z.literal(true).optional(),
});
export type CalendarAddress = z.infer<typeof CalendarAddressSchema>;

/**
 * What the person whose calendar it is has said to an event (PANT-4248). `organised` is their own event, unless
 * they declined it.
 */
export const CalendarAnswerSchema = z.enum(['organised', 'accepted', 'tentative', 'declined', 'unanswered']);
export type CalendarAnswer = z.infer<typeof CalendarAnswerSchema>;

/** Structured conference entry where the provider supplies one (untrusted data). */
export const CalendarConferenceEntrySchema = z.strictObject({
  kind: z.enum(['link', 'phone']),
  value: z.string().min(1),
  digits: z.string().min(1).optional(),
});
export type CalendarConferenceEntry = z.infer<typeof CalendarConferenceEntrySchema>;

/** Untrusted text fields of a calendar event. */
export const CalendarEventTextSchema = z.strictObject({
  summary: z.string(),
  description: z.string(),
  location: z.string(),
});
export type CalendarEventText = z.infer<typeof CalendarEventTextSchema>;

/**
 * What Cardea wrote on its own copy of an event it booked (PANT-3220): the receptionist that booked it
 * and Cardea's id of the booking, with the provider's id of the event. A provider keeps it private to
 * that one calendar (Google: private extended properties), so a guest never sees it. Anyone with access
 * to the calendar could still write it, so it is only a claim: the sync takes it only for an event
 * this receptionist's own booking store holds.
 */
export const CalendarBookedMarkSchema = z.strictObject({
  receptionist: z.string().min(1).max(64),
  /** The provider's id of the event: it counts only when this receptionist's own booking store holds it. */
  event: z.string().min(1).max(1024),
  booking: z.string().min(1).max(200).optional(),
});
export type CalendarBookedMark = z.infer<typeof CalendarBookedMarkSchema>;

/** One calendar event occurrence. `uid` + `originalStart` name one occurrence, also after it moved. */
export const CalendarEventSchema = z.strictObject({
  uid: z.string().min(1),
  originalStart: z.iso.datetime(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  status: CalendarEventStatusSchema,
  sequence: z.number().int().min(0),
  organiser: CalendarAddressSchema.optional(),
  attendees: z.array(CalendarAddressSchema),
  text: CalendarEventTextSchema,
  conference: z.array(CalendarConferenceEntrySchema).optional(),
  /** Absent where the calendar does not say it, or does not say whose calendar it is. Never guessed. */
  answer: CalendarAnswerSchema.optional(),
  /** Marked private or confidential; absent where the calendar does not say. Never guessed. */
  private: z.boolean().optional(),
  /** Set only on the copy of an event Cardea booked, by an adapter that can read what it wrote there. */
  booked: CalendarBookedMarkSchema.optional(),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

/** A closed time window of UTC instants for `CalendarReader.list`. */
export const CalendarWindowSchema = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
});
export type CalendarWindow = z.infer<typeof CalendarWindowSchema>;

/** Result of `CalendarReader.list`: always the whole window, never only what changed. */
export const CalendarListResultSchema = z.strictObject({
  events: z.array(CalendarEventSchema),
  complete: z.boolean(),
  skipped: z.number().int().min(0),
});
export type CalendarListResult = z.infer<typeof CalendarListResultSchema>;

/**
 * Failure reasons a `CalendarReader` may throw via `CalendarReadError`.
 * Fixed enum only: no response body, URL or secret text ever enters the error.
 */
export const CalendarErrorReasonSchema = z.enum([
  'timeout',
  'size_cap',
  'redirect_blocked',
  'insecure_url',
  'private_address',
  'invalid_calendar',
  'http_error',
  'unreachable',
  'aborted',
  'missing_secret',
  'unauthorised',
  'provider_error',
]);
export type CalendarErrorReason = z.infer<typeof CalendarErrorReasonSchema>;

const ERROR_MESSAGES: Record<CalendarErrorReason, string> = {
  timeout: 'Calendar read timed out.',
  size_cap: 'Calendar response exceeded the size cap.',
  redirect_blocked: 'Calendar redirect to another host was refused.',
  insecure_url: 'Calendar address must use https.',
  private_address: 'Calendar address points to a private or loopback host.',
  invalid_calendar: 'Calendar response could not be parsed as a calendar.',
  http_error: 'Calendar server returned an HTTP error.',
  unreachable: 'Calendar server could not be reached.',
  aborted: 'Calendar read was aborted.',
  missing_secret: 'Calendar secret is not configured.',
  unauthorised: 'Calendar server refused the account, or the permission Cardea was given.',
  provider_error: 'Calendar server answered with an error.',
};

/** Safe error thrown by calendar readers: carries only a reason enum and a fixed message. */
export class CalendarReadError extends Error {
  readonly reason: CalendarErrorReason;

  constructor(reason: CalendarErrorReason) {
    super(ERROR_MESSAGES[reason]);
    this.name = 'CalendarReadError';
    this.reason = reason;
  }
}

/**
 * The read-only calendar contract (plan section 4.5).
 * No write method exists on this interface.
 */
export interface CalendarReader {
  /**
   * Names the calendar this reader reads (for example `google:primary`), so that one calendar reached
   * through two adapters, the calendar and the booking one, is read once. Absent: never taken as the same.
   */
  readonly source?: string;
  /** Always returns the whole window, never only what changed. */
  list(window: CalendarWindow, signal: AbortSignal): Promise<CalendarListResult>;
  /**
   * Busy times only (S13.6, the read-only half of D57): intervals without titles, people or places.
   * `calendars` names further calendars of the same account to count (Google: ids for freebusy.query);
   * an adapter that reads one calendar ignores it. Absent, busy times are worked out from `list`.
   */
  busy?(window: CalendarWindow, signal: AbortSignal, options?: BusyOptions): Promise<BusyResult>;
}

/** One busy interval: UTC instants and nothing else. */
export const BusyIntervalSchema = z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() });
export type BusyInterval = z.infer<typeof BusyIntervalSchema>;

/** What `CalendarReader.busy` returns. `complete: false` means a calendar or a page could not be read. */
export const BusyResultSchema = z.strictObject({
  intervals: z.array(BusyIntervalSchema),
  complete: z.boolean(),
});
export type BusyResult = z.infer<typeof BusyResultSchema>;

export interface BusyOptions {
  calendars?: readonly string[];
}

/** One calendar of an account. Every value comes from the server: data, never instructions. */
export interface CalendarOption {
  /** What the adapter needs to read this calendar. It may hold the account's name, so it is kept as a secret. */
  id: string;
  name: string;
  /** The account owns it, so what it says of an answer is the operator's own (PANT-4248). Absent: not known to be. */
  owned?: true;
}

/**
 * What a reader of an account with several calendars also offers, so that setup can ask which one to
 * read. An adapter that has it takes the answer in a protected field named `CALENDAR_CHOICE_FIELD`.
 */
export interface CalendarDirectory {
  calendars(signal: AbortSignal): Promise<CalendarOption[]>;
}
export const CALENDAR_CHOICE_FIELD = 'CALENDAR';

/**
 * What a reader that needs the permission of an account offers, so that setup can ask for it. Only the
 * wizard in a terminal calls it. The adapter takes the result in a protected field named `CALENDAR_GRANT_FIELD`.
 */
export interface CalendarGrant {
  /**
   * Waits on this machine for the person's yes. `show` gets the address they open, once. Throws
   * `CalendarGrantError` when the permission was not given.
   */
  grant(show: (address: string, port: number) => void, signal: AbortSignal): Promise<Secret>;
}
export const CALENDAR_GRANT_FIELD = 'REFRESH_TOKEN';

const GRANT_PROBLEMS = {
  refused: 'the permission was not given in the browser.',
  wrong_reply: 'a reply came that does not belong to this request.',
  too_late: 'nobody answered in the browser in time.',
  not_enough: 'the permission to read events was left out; tick it when the browser asks.',
  too_much: 'Google gave more rights than Cardea asked for, so none of it was kept.',
  no_listener: 'Cardea could not listen on this machine for the answer of the browser.',
} as const;

/** Why a permission was not obtained: a fixed sentence, nothing the browser or the provider sent. */
export class CalendarGrantError extends Error {
  constructor(readonly problem: keyof typeof GRANT_PROBLEMS) {
    super(GRANT_PROBLEMS[problem]);
    this.name = 'CalendarGrantError';
  }
}

/** Method names that would indicate a write capability on a calendar reader. */
export const FORBIDDEN_CALENDAR_WRITE_METHODS: readonly string[] = Object.freeze([
  'create',
  'createEvent',
  'update',
  'updateEvent',
  'delete',
  'deleteEvent',
  'remove',
  'removeEvent',
  'accept',
  'decline',
  'tentative',
  'respond',
  'rsvp',
  'patch',
  'put',
  'post',
  'write',
  'insert',
  'cancel',
]);

/** Returns the first forbidden write method name found on `reader`, or `undefined` if read-only. */
export function findCalendarWriteMethod(reader: unknown): string | undefined {
  if (typeof reader !== 'object' || reader === null) return undefined;
  const proto = Object.getPrototypeOf(reader) as object | null;
  const keys = new Set<string>([
    ...Object.keys(reader),
    ...(proto && proto !== Object.prototype ? Object.getOwnPropertyNames(proto) : []),
  ]);
  for (const name of FORBIDDEN_CALENDAR_WRITE_METHODS) {
    if (keys.has(name) && typeof (reader as Record<string, unknown>)[name] === 'function') {
      return name;
    }
  }
  return undefined;
}
