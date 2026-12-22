// The receptionist's calendar together with the one its booking adapter books on (PANT-3220, booked
// means joined). The meetings sync reads both when they are two calendars, and one event found on both
// (the booked copy, and the invitation the receptionist's own address received) is taken once.
//
// The booking calendar is read only through the booking adapter's `listEvents`, with its own access: the
// sync never reaches into another adapter's settings, grant or client.
import type { BookingAdapter } from '../contracts/booking.js';
import {
  type CalendarEvent,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
} from '../contracts/calendar.js';

/** What the sync needs of a booking adapter: its events, and the calendar they are on. */
export type BookedEvents = Required<Pick<BookingAdapter, 'listEvents'>> & Pick<BookingAdapter, 'eventsSource'>;

/** The booking adapter's events, when it offers them. */
export function bookedEventsOf(adapter: BookingAdapter | undefined): BookedEvents | undefined {
  const listEvents = adapter?.listEvents;
  if (adapter === undefined || listEvents === undefined) return undefined;
  return {
    listEvents: (window, signal) => listEvents.call(adapter, window, signal),
    ...(adapter.eventsSource === undefined ? {} : { eventsSource: adapter.eventsSource }),
  };
}

const keyOf = ({ uid, originalStart }: CalendarEvent): string => `${uid}\n${new Date(originalStart).toISOString()}`;

/**
 * One occurrence once. The copy that carries Cardea's mark wins: on another calendar (the invitation the
 * receptionist's own address got) the provider shows no private mark.
 */
export function mergeEvents(first: readonly CalendarEvent[], second: readonly CalendarEvent[]): CalendarEvent[] {
  const byKey = new Map<string, CalendarEvent>();
  for (const event of [...first, ...second]) {
    const key = keyOf(event);
    const held = byKey.get(key);
    if (held === undefined || (held.booked === undefined && event.booked !== undefined)) byKey.set(key, event);
  }
  return [...byKey.values()];
}

/**
 * The reader the meetings sync uses: the calendar adapter's, the booking adapter's events, or both. A
 * calendar both adapters name is read once, through the calendar adapter. Undefined when there is neither.
 *
 * When the calendar cannot be read the read fails as before. When only the booking calendar cannot be
 * read, the calendar's events are given with `complete: false`, so that nothing missing is taken for
 * cancelled.
 */
export function withBookedEvents(
  calendar: CalendarReader | undefined,
  booked: BookedEvents | undefined,
): CalendarReader | undefined {
  if (booked === undefined) return calendar;
  const same = calendar?.source !== undefined && calendar.source === booked.eventsSource;
  if (same) return calendar;
  const readBooked = (window: Parameters<CalendarReader['list']>[0], signal: AbortSignal) =>
    booked.listEvents(window, signal);
  if (calendar === undefined) return { list: readBooked };
  return {
    async list(window, signal): Promise<CalendarListResult> {
      const [own, books] = await Promise.allSettled([calendar.list(window, signal), readBooked(window, signal)]);
      if (own.status === 'rejected') throw own.reason;
      if (books.status === 'rejected') {
        if (signal.aborted) throw new CalendarReadError('aborted');
        return { ...own.value, complete: false };
      }
      return {
        events: mergeEvents(own.value.events, books.value.events),
        complete: own.value.complete && books.value.complete,
        skipped: own.value.skipped + books.value.skipped,
      };
    },
  };
}
