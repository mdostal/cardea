// The busy times of one receptionist's calendar for the pre-call cheatsheet (PANT-2946, S13.8): the same read
// the booking path makes (S13.6), across the calendars the policy names. Opened per call and closed again.
import { busyAcross } from '../calendar/busy.js';
import type { BusyResult, CalendarReader } from '../contracts/calendar.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { HomeRuntime } from './adapters.js';

export interface CalendarBusyDeps {
  open(home: HomePath): HomeRuntime;
}

/** Undefined when the receptionist has no calendar set up; throws when it cannot be opened. */
export function createCalendarBusy(deps: CalendarBusyDeps) {
  return async (
    home: HomePath,
    slug: Slug,
    calendars: readonly string[] | undefined,
    window: { from: string; to: string },
    signal: AbortSignal,
  ): Promise<BusyResult | undefined> => {
    const runtime = deps.open(home);
    try {
      const resolved = await runtime.resolver.get(slug, CALENDAR_CAPABILITY);
      if (!resolved.ok) return undefined;
      return await busyAcross(
        [{ reader: resolved.instance as CalendarReader, ...(calendars === undefined ? {} : { calendars }) }],
        window,
        signal,
      );
    } finally {
      await runtime.close();
    }
  };
}
