// Booking operations (d4-booking-contract, D27, D4.16): list requests, approve, refuse, and cancel
// a booking made by Cardea; create a meeting and move one (PANT-2718). Exposed on CLI, API, MCP and
// UI. Caller-supplied text (`attendee_name`, `attendee_email`, `note`, `title`, `guests`) comes back
// only under `untrusted`. Over MCP `booking.create` only ever holds a request for approval.
// A busy time (S21-03): create and approve name what blocks it under `busy` (event titles and the
// provider's words under `untrusted`, to the operator only); `over_busy` books over it on the CLI and
// the operator API. Over MCP `over_busy` only holds the request, showing the blocker, and approve refuses it.
import { z } from 'zod';
import { type BookingActionResult, BUSY_ON_CALENDAR } from '../../booking/service.js';
import { BOOKING_ORIGINS, BOOKING_STATES, type StoredBooking } from '../../booking/store.js';
import { BOOKING_BLOCKERS_MAX, BOOKING_GUESTS_MAX, type BookingBusy } from '../../contracts/booking.js';
import { untrusted } from '../../control/untrusted.js';
import { RefusedOperationError } from '../registry.js';
import { type BookingServices, type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { limitField, recordIdField } from './records.js';

const bookingServicesOf = (ctx: OperationContext): BookingServices => {
  if (ctx.services.booking === undefined) {
    throw new RefusedOperationError('Booking operations are not available in this build.');
  }
  return ctx.services.booking;
};

const outside = () => untrusted(z.string(), { source: 'party' }).nullable();

const bookingFields = {
  id: z.string(),
  event_type_id: z.string(),
  slot_start: z.string(),
  slot_end: z.string().nullable(),
  state: z.enum(BOOKING_STATES),
  provider_booking_id: z.string().nullable(),
  link_url: z.string().nullable(),
  link_expires_at: z.string().nullable(),
  attendee_time_zone: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  attendee_name: untrusted(z.string(), { source: 'party' }),
  attendee_email: outside(),
  note: outside(),
  title: outside(),
  /** Each guest's name and email are marked: `bookings[<i>].guests[<j>].name`, `.email`. */
  guests: z.array(
    z.strictObject({
      name: untrusted(z.string(), { source: 'party' }),
      email: untrusted(z.string(), { source: 'party' }),
    }),
  ),
  /** True or false when the request said; null when the receptionist's `booking.meet_link` decides. */
  meeting_link: z.boolean().nullable(),
  meeting_url: z.string().nullable(),
  origin: z.enum(BOOKING_ORIGINS),
  /** True when booking this sends calendar invitations to the attendee and every guest. */
  invites_go_out: z.boolean(),
  /** The attendee's first booking on a setup link: the setup interview (S16-11). */
  intake_call: z.boolean(),
};

const toRow = (b: StoredBooking) => ({
  id: b.id,
  event_type_id: b.eventTypeId,
  slot_start: b.slotStart,
  slot_end: b.slotEnd,
  state: b.state,
  provider_booking_id: b.providerBookingId,
  link_url: b.linkUrl,
  link_expires_at: b.linkExpiresAt,
  attendee_time_zone: b.attendeeTimeZone,
  created_at: b.createdAt,
  updated_at: b.updatedAt,
  attendee_name: b.attendeeName,
  attendee_email: b.attendeeEmail,
  note: b.note,
  title: b.title,
  guests: b.guests.map((g) => ({ name: g.name, email: g.email })),
  meeting_link: b.meetingLink,
  meeting_url: b.meetingUrl,
  origin: b.origin,
  invites_go_out: b.attendeeEmail !== null || b.guests.length > 0,
  intake_call: b.intakeCall === true,
});

const listInput = z.strictObject({ slug: slugField, limit: limitField });
const listOutput = z.strictObject({
  bookings: z.array(z.strictObject({ ...bookingFields, brief: outside() })),
  cannot_book: z
    .string()
    .nullable()
    .describe('why the receptionist cannot book although a booking calendar is connected, or null (PANT-3418)'),
});

export const bookingListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'booking.list',
  description:
    "List a receptionist's booking requests and Cardea-made bookings, newest first. Caller name, email and note come back under untrusted.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, limit }) {
    const services = bookingServicesOf(ctx);
    return {
      bookings: (await services.list(ctx.home, slug, limit)).map((b) => ({
        ...toRow(b),
        brief: b.brief ?? null,
      })),
      cannot_book: (await services.cannotBook?.(ctx.home, slug)) ?? null,
    };
  },
};

const oneInput = z.strictObject({ slug: slugField, id: recordIdField });
const oneOutput = z.strictObject({ booking: z.strictObject(bookingFields) });

/** What blocks a busy time (S21-03). Titles and the provider's words are outside text: under `untrusted`. */
const busyField = z
  .strictObject({
    notice: z.string().describe('what happened and what the operator can do'),
    can_book_over: z.boolean().describe('true when over_busy can book over it on the CLI or operator API'),
    blockers: z
      .array(
        z.strictObject({
          start: z.string().describe('an ISO time, or a YYYY-MM-DD date for an all-day event'),
          end: z.string(),
          all_day: z.boolean(),
          out_of_office: z.boolean(),
          title: untrusted(z.string(), { source: 'party' }),
        }),
      )
      .max(BOOKING_BLOCKERS_MAX),
    provider_reason: outside().describe("the booking provider's own words when it refused the time"),
  })
  .nullable();

const busyOutput = z.strictObject({ booking: z.strictObject(bookingFields), busy: busyField });

const overBusyField = z
  .boolean()
  .optional()
  .describe(
    "book over a busy time on the receptionist's own calendar (CLI and operator API); over MCP create only holds it",
  );

const toBusy = (busy: BookingBusy, notice: string, canBookOver: boolean): z.infer<typeof busyField> => ({
  notice,
  can_book_over: canBookOver,
  blockers: busy.blockers.map((b) => ({
    start: b.start,
    end: b.end,
    all_day: b.allDay,
    out_of_office: b.outOfOffice,
    title: b.title,
  })),
  provider_reason: busy.providerReason ?? null,
});

/** A busy refusal with the request still held returns it with `busy`; any other refusal is refused. */
function busyResult(res: BookingActionResult, heldNotice: string): z.infer<typeof busyOutput> {
  if (res.ok) {
    return {
      booking: toRow(res.booking),
      // Only a calendar that can book over answers `busyAt`, so a held meeting with `busy` can be.
      busy: res.busy ? toBusy(res.busy, heldNotice, true) : null,
    };
  }
  if (res.busy && res.booking) {
    return {
      booking: toRow(res.booking),
      busy: toBusy(res.busy, res.reason, res.reason === BUSY_ON_CALENDAR && res.booking.origin === 'operator'),
    };
  }
  throw new RefusedOperationError(res.reason);
}

/** Said with a meeting held over MCP that asked to book over a busy time (S21-03). */
const HELD_OVER_BUSY =
  'The time is busy (see busy). Over MCP the meeting is only held: the operator approves it with booking approve --over-busy at the terminal or the operator API.';

const approveInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  email: z.email().max(254).optional().describe("the caller's email address, when the request has none"),
  over_busy: overBusyField,
});

export const bookingApproveOperation: Operation<typeof approveInput, typeof busyOutput> = {
  name: 'booking.approve',
  description:
    'Approve a held booking request and book it once with the configured booking adapter. A busy time comes back held, with what blocks it under busy; over_busy books over it (not over MCP).',
  input: approveInput,
  output: busyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, email, over_busy }) {
    if (over_busy && surfaceOf(ctx) === 'mcp') {
      throw new RefusedOperationError(
        'Booking over a busy time needs the operator: use booking approve --over-busy at the terminal or the operator API.',
      );
    }
    const res = await bookingServicesOf(ctx).approve(ctx.home, slug, id, email, { overBusy: over_busy === true });
    return busyResult(res, HELD_OVER_BUSY);
  },
};

export const bookingRefuseOperation: Operation<typeof oneInput, typeof oneOutput> = {
  name: 'booking.refuse',
  description: 'Refuse a held booking request without booking anything.',
  input: oneInput,
  output: oneOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const res = await bookingServicesOf(ctx).refuse(ctx.home, slug, id);
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { booking: toRow(res.booking) };
  },
};

export const bookingCancelOperation: Operation<typeof oneInput, typeof oneOutput> = {
  name: 'booking.cancel',
  description: 'Cancel a booking that was made by Cardea.',
  input: oneInput,
  output: oneOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id }) {
    const res = await bookingServicesOf(ctx).cancel(ctx.home, slug, id);
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { booking: toRow(res.booking) };
  },
};

const isoTime = z.iso.datetime({ offset: true });

const createInput = z.strictObject({
  slug: slugField,
  title: z.string().trim().min(1).max(200).describe('the meeting title the invitation shows'),
  start: isoTime.describe('when the meeting starts, an ISO 8601 time with its offset'),
  end: isoTime.optional().describe('when it ends; without it the event type sets the length'),
  event_type: z.string().min(1).max(200).optional().describe('the event type; default booking.event_type'),
  attendees: z
    .array(z.strictObject({ name: z.string().trim().min(1).max(200), email: z.email().max(254) }))
    .min(1)
    .max(BOOKING_GUESTS_MAX + 1)
    .describe('who is invited; the first is the main attendee'),
  note: z.string().max(500).optional().describe('the invitation description'),
  meeting_link: z.boolean().optional().describe('add a video meeting link; default booking.meet_link'),
  setup_link: z
    .boolean()
    .optional()
    .describe("booked on a setup link: the attendee's first one is the setup call, and its invitation says so"),
  over_busy: overBusyField,
});

export const bookingCreateOperation: Operation<typeof createInput, typeof busyOutput> = {
  name: 'booking.create',
  description:
    'Create a meeting with invitations. It is held for approval unless booking.create_mode is book; over MCP it is always held. A busy time comes back held, with what blocks it under busy; over_busy books over it (over MCP it is only held, showing the blocker).',
  input: createInput,
  output: busyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const res = await bookingServicesOf(ctx).create(
      ctx.home,
      input.slug,
      {
        title: input.title,
        start: input.start,
        ...(input.end ? { end: input.end } : {}),
        ...(input.event_type ? { eventTypeId: input.event_type } : {}),
        attendees: input.attendees,
        ...(input.note ? { note: input.note } : {}),
        ...(input.meeting_link === undefined ? {} : { meetingLink: input.meeting_link }),
        ...(input.setup_link ? { setupLink: true } : {}),
      },
      { holdOnly: surfaceOf(ctx) === 'mcp', ...(input.over_busy ? { overBusy: true } : {}) },
    );
    return busyResult(res, HELD_OVER_BUSY);
  },
};

const rescheduleInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  start: isoTime.describe('the new start, an ISO 8601 time with its offset'),
  end: isoTime.optional().describe('the new end; without it the event type sets the length'),
});

const rescheduleOutput = z.strictObject({
  booking: z.strictObject(bookingFields),
  /** Set when the calendar cannot move a booking: the one-use link to send the attendee instead. */
  link: z.string().nullable(),
  notice: z.string().nullable(),
});

export const bookingRescheduleOperation: Operation<typeof rescheduleInput, typeof rescheduleOutput> = {
  name: 'booking.reschedule',
  description:
    'Move a booking made by Cardea; the attendees are told. Where the calendar cannot move one (Calendly), it is cancelled and a one-use link is returned to send instead.',
  input: rescheduleInput,
  output: rescheduleOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, start, end }) {
    const res = await bookingServicesOf(ctx).reschedule(ctx.home, slug, id, { start, ...(end ? { end } : {}) });
    if (!res.ok) throw new RefusedOperationError(res.reason);
    return { booking: toRow(res.booking), link: res.link?.url ?? null, notice: res.notice ?? null };
  },
};

const briefOutput = z.strictObject({ brief: outside() });
type BriefOperation = Operation<typeof oneInput, typeof briefOutput>;

function briefHandler(refresh: boolean): BriefOperation['handler'] {
  return async (ctx, { slug, id }) => {
    const service = bookingServicesOf(ctx);
    if (!service.brief) throw new RefusedOperationError('Booking research is unavailable.');
    return { brief: await service.brief(ctx.home, slug, id, refresh) };
  };
}

export const briefShowOperation: BriefOperation = {
  name: 'brief.show',
  description: 'Read the stored operator brief for a booking. Outside text is under untrusted.',
  input: oneInput,
  output: briefOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  handler: briefHandler(false),
};

export const briefRefreshOperation: BriefOperation = {
  name: 'brief.refresh',
  description: 'Refresh operator research for a future booking. A changed brief queues an operator notice.',
  input: oneInput,
  output: briefOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: briefHandler(true),
};

export const BOOKING_OPERATIONS = [
  briefShowOperation,
  briefRefreshOperation,
  bookingListOperation,
  bookingApproveOperation,
  bookingRefuseOperation,
  bookingCancelOperation,
  bookingCreateOperation,
  bookingRescheduleOperation,
] as const;
