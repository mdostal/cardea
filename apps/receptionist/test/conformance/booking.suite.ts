// Booking adapter conformance suite (d4-booking-contract, D4.13).
//
// Every booking adapter (`booking.calcom`, and later `booking.calendly`) adds one subject file
// under `test/conformance/booking-adapters/` and passes this suite unchanged.
import {
  type BookingAdapter,
  BookedAppointmentSchema,
  BookingError,
  BookingEventTypeSchema,
  BookingLinkSchema,
  BookingSlotSchema,
} from '../../src/contracts/booking.js';
import type { SuiteRunner } from './calendar.suite.js';

export interface BookingConformanceFixture {
  eventTypeId: string;
  window: { from: string; to: string; timeZone?: string };
  attendee: { name: string; email: string; phone?: string; timeZone: string };
}

export interface BookingAdapterSubjectInstance {
  adapter: BookingAdapter;
  fixture: BookingConformanceFixture;
  /** Marks a slot as taken on the fake provider before `book` is called (to test `slot_taken`). */
  takeSlot(start: string): void;
  dispose(): Promise<void>;
}

export interface BookingAdapterSubjectFile {
  id: string;
  create(): Promise<BookingAdapterSubjectInstance>;
}

export const BOOKING_CASES = Object.freeze({
  eventTypes: 'lists event types matching the strict schema',
  slots: 'lists free slots in the window matching the strict schema',
  book: 'books a free slot and returns a valid appointment',
  slotTaken: 'throws BookingError(slot_taken) when the slot is already taken',
  link: 'mints a single-use expiring booking link',
  cancel: 'cancels a booking made by Cardea',
  aborted: 'honours an aborted signal',
});

export function bookingConformance(subject: BookingAdapterSubjectFile, runner: SuiteRunner): void {
  runner.describe(`booking conformance: ${subject.id}`, () => {
    runner.it(BOOKING_CASES.eventTypes, async () => {
      const instance = await subject.create();
      try {
        const types = await instance.adapter.eventTypes(AbortSignal.timeout(5_000));
        runner.expect(types.length).toBeGreaterThan(0);
        for (const item of types) BookingEventTypeSchema.parse(item);
        runner.expect(types.some((t) => t.id === instance.fixture.eventTypeId)).toBe(true);
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.slots, async () => {
      const instance = await subject.create();
      try {
        const slots = await instance.adapter.slots(
          { eventTypeId: instance.fixture.eventTypeId, ...instance.fixture.window },
          AbortSignal.timeout(5_000),
        );
        runner.expect(slots.length).toBeGreaterThan(0);
        for (const slot of slots) BookingSlotSchema.parse(slot);
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.book, async () => {
      const instance = await subject.create();
      try {
        const slots = await instance.adapter.slots(
          { eventTypeId: instance.fixture.eventTypeId, ...instance.fixture.window },
          AbortSignal.timeout(5_000),
        );
        const first = slots[0];
        runner.expect(first).toBeDefined();
        const booked = await instance.adapter.book(
          { slot: first!, attendee: instance.fixture.attendee, note: 'Introductory call' },
          AbortSignal.timeout(5_000),
        );
        const parsed = BookedAppointmentSchema.parse(booked);
        runner.expect(parsed.eventTypeId).toBe(instance.fixture.eventTypeId);
        runner.expect(new Date(parsed.start).getTime()).toBe(new Date(first!.start).getTime());
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.slotTaken, async () => {
      const instance = await subject.create();
      try {
        const slots = await instance.adapter.slots(
          { eventTypeId: instance.fixture.eventTypeId, ...instance.fixture.window },
          AbortSignal.timeout(5_000),
        );
        const first = slots[0];
        runner.expect(first).toBeDefined();
        instance.takeSlot(first!.start);
        let caught: unknown;
        try {
          await instance.adapter.book(
            { slot: first!, attendee: instance.fixture.attendee },
            AbortSignal.timeout(5_000),
          );
        } catch (err) {
          caught = err;
        }
        runner.expect(caught).toBeInstanceOf(BookingError);
        runner.expect((caught as BookingError).reason).toBe('slot_taken');
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.link, async () => {
      const instance = await subject.create();
      try {
        const link = await instance.adapter.link(
          { eventType: instance.fixture.eventTypeId },
          AbortSignal.timeout(5_000),
        );
        const parsed = BookingLinkSchema.parse(link);
        runner.expect(parsed.oneUse).toBe(true);
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.cancel, async () => {
      const instance = await subject.create();
      try {
        const slots = await instance.adapter.slots(
          { eventTypeId: instance.fixture.eventTypeId, ...instance.fixture.window },
          AbortSignal.timeout(5_000),
        );
        const booked = await instance.adapter.book(
          { slot: slots[0]!, attendee: instance.fixture.attendee },
          AbortSignal.timeout(5_000),
        );
        await instance.adapter.cancel(booked.bookingId, AbortSignal.timeout(5_000));
      } finally {
        await instance.dispose();
      }
    });

    runner.it(BOOKING_CASES.aborted, async () => {
      const instance = await subject.create();
      try {
        const controller = new AbortController();
        controller.abort();
        let caught: unknown;
        try {
          await instance.adapter.eventTypes(controller.signal);
        } catch (err) {
          caught = err;
        }
        runner.expect(caught).toBeInstanceOf(BookingError);
        runner.expect((caught as BookingError).reason).toBe('aborted');
      } finally {
        await instance.dispose();
      }
    });
  });
}
