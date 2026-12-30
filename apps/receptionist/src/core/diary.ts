// Reads every calendar the receptionists of an install are connected to, for the check of dates before sending
// (s46-dates). Read only; of a meeting only its times and the addresses on it are taken, never its title.
import { busyFromEvents, readBusy } from '../calendar/busy.js';
import { bookedEventsOf } from '../calendar/with-booked.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import type { CalendarListResult, CalendarReader } from '../contracts/calendar.js';
import type { HomePath } from '../home/resolve.js';
import type { DiaryMeeting, DiaryPart, DiaryRead } from '../outgoing/diary.js';
import { readCalendarPolicy } from '../policy/store.js';
import type { Slug } from '../store/slug.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { HomeRuntime } from './adapters.js';

export interface InstallDiaryDeps {
  home: HomePath;
  runtime(): HomeRuntime;
  /** The receptionists that are set up. */
  slugs(): Promise<readonly Slug[]>;
  warn(slug: string, error: unknown, message: string): void;
}

/** How long one calendar may take: less than all together, so that the one that hangs is named and not all of them. */
const ONE_MS = 8_000;

const meetingsOf = ({ events }: CalendarListResult): DiaryMeeting[] =>
  events
    .filter(({ status }) => status !== 'cancelled')
    .map(({ start, end, attendees, organiser }) => ({
      start,
      end,
      people: [...attendees, ...(organiser === undefined ? [] : [organiser])].map(({ address }) =>
        address.replace(/^mailto:/i, '').toLowerCase(),
      ),
    }));

export function installDiary(deps: InstallDiaryDeps): DiaryRead {
  return async (window, signal) => {
    const runtime = deps.runtime();
    const parts: (() => Promise<DiaryPart>)[] = [];
    /** One calendar that several receptionists use is read once. */
    const known = new Set<string>();
    const add = (slug: Slug, name: string, read: (signal: AbortSignal) => Promise<Omit<DiaryPart, 'name'>>) =>
      parts.push(async () => {
        const stop = new AbortController();
        const limit = AbortSignal.any([signal, stop.signal]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('the calendar did not answer in time')), ONE_MS);
          });
          return { name, ...(await Promise.race([read(limit), late])) };
        } catch (error) {
          deps.warn(slug, error, 'a calendar could not be read before sending');
          return { name };
        } finally {
          clearTimeout(timer);
          stop.abort();
        }
      });
    /** The adapter chosen for this; undefined for none, and one that cannot be opened counts as not read. */
    const chosen = async (slug: Slug, capability: string): Promise<{ id: string; instance?: unknown } | undefined> => {
      const choice = await runtime.choose(slug, capability);
      if (choice === null) return undefined;
      const resolved = await runtime.resolver.get(slug, capability).catch(() => undefined);
      return { id: choice.adapterId, ...(resolved?.ok ? { instance: resolved.instance } : {}) };
    };
    await Promise.all(
      (await deps.slugs()).map(async (slug) => {
        const calendar = await chosen(slug, CALENDAR_CAPABILITY);
        const booking = await chosen(slug, BOOKING_CAPABILITY);
        const reader = calendar?.instance as CalendarReader | undefined;
        const nameOf = (id: string) => `the calendar of ${slug} (${id})`;
        if (calendar !== undefined && reader === undefined)
          add(slug, nameOf(calendar.id), () => Promise.reject(new Error('it could not be opened')));
        const calendars = readCalendarPolicy(deps.home, slug)?.policy.busy_calendars;
        const key = reader?.source === undefined ? undefined : `${reader.source} ${JSON.stringify(calendars ?? [])}`;
        if (calendar !== undefined && reader !== undefined && !(key !== undefined && known.has(key))) {
          if (key !== undefined) known.add(key);
          add(slug, nameOf(calendar.id), async (limit) => {
            const listed = reader.list(window, limit);
            if (reader.busy === undefined) {
              const { complete, intervals } = busyFromEvents(await listed);
              return { ...(complete ? { busy: intervals } : {}), meetings: meetingsOf(await listed) };
            }
            const [busy, list] = await Promise.all([
              readBusy(reader, window, limit, calendars),
              // Who is in a meeting only spares the operator a question; without it the time counts as taken.
              listed.catch(() => undefined),
            ]);
            return { ...(busy.complete ? { busy: busy.intervals } : {}), meetings: list ? meetingsOf(list) : [] };
          });
        }
        const booked = bookedEventsOf(booking?.instance as BookingAdapter | undefined);
        const source = booked?.eventsSource;
        const bookedKey = `booked ${source}`;
        if (booking === undefined || booked === undefined) return;
        if (source !== undefined && (source === reader?.source || known.has(bookedKey))) return;
        known.add(bookedKey);
        add(slug, nameOf(booking.id), async (limit) => {
          const list = await booked.listEvents(window, limit);
          const { complete, intervals } = busyFromEvents(list);
          return { ...(complete ? { busy: intervals } : {}), meetings: meetingsOf(list) };
        });
      }),
    );
    return Promise.all(parts.map((read) => read()));
  };
}
