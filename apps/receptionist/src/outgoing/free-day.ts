// "Does 2 PM work?" without a day (s46-free-day, PANT-4344): before the reply is written, code looks which of the days the
// conversation speaks of are free at that time, and says so to whoever writes it. Our own words only: nothing they wrote
// is in here. What the text then names is checked again before it leaves (`date-judge.ts`).
import type { BusyInterval } from '../contracts/calendar.js';
import type { CalendarPolicy } from '../policy/schema.js';
import { refusalOf, segmentLabel } from '../policy/slots.js';
import { bookingOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { bookingsOf, linesOf, readLines } from './date-check.js';
import { daysKnown, instants, type SaidLine, talkedAbout } from './date-judge.js';
import { type Day, instantOf, localOf, weekdayOf } from './date-words.js';
import { DIARY_DAYS, readDiary } from './diary.js';
import { withInstallFiles } from './files.js';
import { personOf } from './person.js';

const MINUTE = 60_000;
const OFFERED = 3;
/** Somebody waits for the answer. */
const WAIT_MS = 6_000;

export interface FreeDayInput {
  readonly contactId: string;
  /** What they just wrote: where their words are not kept, the record does not have it. */
  readonly words: string;
  readonly salt: string;
  readonly now: number;
  readonly policy?: CalendarPolicy | undefined;
  readonly waitMs?: number;
  warn?(error: unknown, message: string): void;
}

/** What to tell the one who writes the reply; undefined when they asked nothing of the kind. */
export function freeDay(store: ReceptionistStore, input: FreeDayInput): Promise<string | undefined> {
  const { now, policy } = input;
  return withInstallFiles(store, async (files) => {
    const zone = bookingOf((await readSettings(store)).document).time_zone;
    const person = await personOf(files, input.salt, [input.contactId]);
    const ids = JSON.stringify([...person.maybe]);
    const emails = new Set([...person.emails].map((one) => one.toLowerCase()));
    const { booked, taken } = await bookingsOf(files, ids, emails, now);
    const kept = await linesOf(files, ids);
    const last = kept.at(-1);
    const theirs: SaidLine = { at: new Date(now).toISOString(), left: false, words: input.words, other: false };
    const lines =
      last !== undefined && !last.left && last.words === null ? [...kept.slice(0, -1), theirs] : [...kept, theirs];
    const talked = talkedAbout(await readLines(lines, zone), booked, now, zone);
    const [asked] = talked.asked;
    if (asked?.time === undefined) return undefined;
    if (!daysKnown(talked))
      return 'They asked about a time without a day, and the conversation does not say which day they mean. Do not guess one and name no date: the operator is asked first. Write only the short question which day they mean.';

    const today = localOf(now, zone).day;
    const spans = talked.agreed.length > 0 ? [] : talked.given;
    const days = [
      ...new Set<Day>(
        spans.length > 0
          ? spans.flatMap(({ from, to }) => {
              const first = Math.max(from, today);
              return Array.from({ length: Math.max(0, Math.min(to, first + 13) - first + 1) }, (_, n) => first + n);
            })
          : [...talked.agreed, ...talked.offered].map(({ day }) => day),
      ),
    ]
      .filter(
        (day) =>
          day >= today &&
          !talked.without.some(({ from, to, mention }) => mention.time === undefined && day >= from && day <= to),
      )
      .sort((a, b) => a - b);
    const [first] = days;
    const end = days.at(-1);
    if (first === undefined || end === undefined) return undefined;
    // The one day they mean is known, and with a time agreed there is nothing to look for.
    if (talked.agreed.length > 0) return undefined;

    const diary = await readDiary(
      store.install?.home ?? '',
      {
        from: new Date(instantOf(first - 1, 0, zone)).toISOString(),
        to: new Date(instantOf(Math.min(end, first + DIARY_DAYS) + 2, 0, zone)).toISOString(),
      },
      { waitMs: input.waitMs ?? WAIT_MS, ...(input.warn === undefined ? {} : { warn: input.warn }) },
    );
    if (diary === undefined || diary.connected === 0 || diary.failed.length > 0)
      return 'They asked about a time without a day, and the calendar could not be read just now. Do not say that a time is free: say that you will come back with a day.';

    const length = (policy?.segment_minutes ?? 30) * MINUTE;
    const over = (start: number, { start: from, end: to }: { start: string; end: string | null }) =>
      Date.parse(from) < start + length && (to === null ? Date.parse(from) + length : Date.parse(to)) > start;
    const busy: readonly { start: string; end: string | null }[] = [
      ...(diary.busy as readonly BusyInterval[]),
      ...taken,
    ];
    const free = (start: number): boolean => {
      if (start <= now || busy.some((one) => over(start, one))) return false;
      if (policy !== undefined) return refusalOf({ policy, busy: diary.busy, now }, start) === undefined;
      const { day, minutes } = localOf(start, zone);
      const weekday = weekdayOf(day);
      return weekday > 0 && weekday < 6 && minutes >= 9 * 60 && minutes + length / MINUTE <= 17 * 60;
    };
    const label = (start: number) => segmentLabel(start, start + length, zone, asked.time?.zone);
    const wanted = (day: Day) => instants(asked, day, zone)?.start ?? Number.NaN;
    const fits = days.map(wanted).filter(free).slice(0, OFFERED);
    if (fits.length > 0)
      return `They asked about a time without a day. Of the days this conversation is about, it is free on: ${fits.map(label).join('; ')}. Name one of these in your answer, with the weekday, the date and the time zone as written here.`;

    const near = days
      .flatMap((day) => Array.from({ length: 48 }, (_, n) => ({ day, start: instantOf(day, n * 30, zone) })))
      .filter(({ start }) => free(start))
      .map((one) => ({ ...one, apart: Math.abs(one.start - wanted(one.day)) }))
      .sort((a, b) => a.apart - b.apart || a.start - b.start)
      .slice(0, OFFERED)
      .map(({ start }) => start)
      .sort((a, b) => a - b);
    return near.length > 0
      ? `They asked about a time without a day. On none of the days this conversation is about is it free. The nearest free times on those days are: ${near.map(label).join('; ')}. Say that the time they asked for is taken, and offer these, with the weekday, the date and the time zone as written here.`
      : 'They asked about a time without a day, and nothing is free on the days this conversation is about. Say so, name no time, and ask for other days.';
  });
}
