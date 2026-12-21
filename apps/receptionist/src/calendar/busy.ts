// Busy times across a receptionist's calendars (S13.6, PANT-2941, grill G11, the read-only half of D57).
//
// A calendar reader may answer `busy(window)` itself (Google asks freebusy.query for every listed
// calendar); for the others busy times are worked out from `list`: every event that is not cancelled
// is busy for its whole length. Only start and end leave this file: never a title, a person or a place.
import type {
  BusyInterval,
  BusyResult,
  CalendarListResult,
  CalendarReader,
  CalendarWindow,
} from '../contracts/calendar.js';

/** The busy intervals of a list result: every event not cancelled. */
export function busyFromEvents(result: CalendarListResult): BusyResult {
  return {
    intervals: mergeIntervals(
      result.events.filter((event) => event.status !== 'cancelled').map(({ start, end }) => ({ start, end })),
    ),
    complete: result.complete,
  };
}

/** Sorts and joins overlapping or touching intervals; drops empty ones. */
export function mergeIntervals(intervals: readonly BusyInterval[]): BusyInterval[] {
  const sorted = intervals
    .map((i) => ({ s: Date.parse(i.start), e: Date.parse(i.end) }))
    .filter((i) => Number.isFinite(i.s) && Number.isFinite(i.e) && i.e > i.s)
    .sort((a, b) => a.s - b.s);
  const out: { s: number; e: number }[] = [];
  for (const i of sorted) {
    const last = out.at(-1);
    if (last !== undefined && i.s <= last.e) last.e = Math.max(last.e, i.e);
    else out.push({ ...i });
  }
  return out.map((i) => ({ start: new Date(i.s).toISOString(), end: new Date(i.e).toISOString() }));
}

/** The busy times of one reader: its own `busy` when it has one, else worked out from `list`. */
export async function readBusy(
  reader: CalendarReader,
  window: CalendarWindow,
  signal: AbortSignal,
  calendars?: readonly string[],
): Promise<BusyResult> {
  if (reader.busy !== undefined)
    return reader.busy(window, signal, calendars === undefined ? undefined : { calendars });
  return busyFromEvents(await reader.list(window, signal));
}

/**
 * The busy times of several readers together. A reader that fails makes the answer incomplete; it never
 * hides the others. Callers that need certainty treat `complete: false` as "do not offer".
 */
export async function busyAcross(
  readers: readonly { reader: CalendarReader; calendars?: readonly string[] }[],
  window: CalendarWindow,
  signal: AbortSignal,
): Promise<BusyResult> {
  const results = await Promise.allSettled(readers.map((r) => readBusy(r.reader, window, signal, r.calendars)));
  const intervals: BusyInterval[] = [];
  let complete = true;
  for (const result of results) {
    if (result.status === 'rejected') {
      complete = false;
      continue;
    }
    intervals.push(...result.value.intervals);
    if (!result.value.complete) complete = false;
  }
  return { intervals: mergeIntervals(intervals), complete };
}
