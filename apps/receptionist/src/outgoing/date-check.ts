// The check of the dates in a finished text (s46-dates, D180): reads what was said with this person in the files of the
// whole install, their bookings, and once all connected calendars, and has `date-judge.ts` say what does not fit.
import { bookingOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import {
  type Booked,
  type DateFinding,
  datesOf,
  daysToAsk,
  finding,
  judgeDates,
  type LineRead,
  openDays,
  readLine,
  type SaidLine,
  TOO_FAR,
  talkedAbout,
} from './date-judge.js';
import { type Day, instantOf, prepareDates } from './date-words.js';
import { DIARY_DAYS, type Diary, readDiary } from './diary.js';
import type { InstallFile, Person } from './person.js';

/** All lines up to here are read; of older ones those that still name a day ahead. */
const LINES = 40;
/** Older lines looked through for that. */
const OLDER = 500;
/** The first words of a mail a search found (`mail_seen`) end here at the latest. */
const PREVIEW = 300;
/** Of so many newest lines each has to be known whole. */
const NEWEST = 10;

/** No longer at a stretch than this, beside the one line that is being read: live calls share this process. */
const TURN_MS = 5;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
/** So many characters of a conversation are read for one send, the newest first; what lies beyond counts as not read. */
const WORK_MAX = 400_000;
/** A date costs as much as so many characters. */
const DATE_WORK = 1_000;
const TOO_LONG: LineRead = {
  wanted: [],
  refused: [],
  asked: [],
  change: false,
  otherDay: false,
  yes: false,
  no: undefined,
  asks: false,
  dates: 0,
  unsure: true,
};
/** The subject of an answer is that of the thread, and says nothing new. */
const ANSWERED = /^\s*(?:re|aw|sv|fwd?|wg)\s*:/i;

const NOT_ASKED: Diary = { connected: 1, failed: [], busy: [], meetings: [] };

export interface DateCheckDeps {
  readonly home: string;
  /** Of a new mail: checked like the text. */
  readonly subject?: string | undefined;
  readonly waitMs?: number | undefined;
  warn?(error: unknown, message: string): void;
}

/** One check: the calendars are read at the first look and the later looks take that answer. */
export interface DateCheck {
  look(
    files: readonly InstallFile[],
    persons: readonly Person[],
    emails: readonly string[],
    now: number,
  ): Promise<DateFinding[]>;
}

export async function linesOf(files: readonly InstallFile[], ids: string): Promise<SaidLine[]> {
  const lines: SaidLine[] = [];
  for (const [n, { db }] of files.entries()) {
    const rows = await db.all<{ at: string; direction: string; words: string | null }>(
      `select at, direction, words from message_record
        where contact_id in (select value from json_each(?)) and kind in ('message', 'call')
        order by at desc, seq desc limit ?`,
      [ids, LINES + OLDER],
    );
    lines.push(...rows.map(({ at, direction, words }) => ({ at, words, left: direction === 'left', other: n > 0 })));
    for (const { at, direction, words } of await db.all<{ at: string; direction: string; words: string | null }>(
      `select m.at, m.direction, m.words from mail_seen m where m.contact_id in (select value from json_each(?))
          and not exists (select 1 from message_record r where r.channel_id = m.channel_id
            and r.direction = m.direction and (r.message_ref = m.ref or r.at = m.at))
        group by m.channel_id, m.ref`,
      [ids],
    ))
      lines.push({
        at,
        words: words ?? '',
        left: direction === 'left',
        other: n > 0,
        cut: (words?.length ?? 0) >= PREVIEW,
      });
  }
  lines.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  // Of an older line only a date still ahead matters; one that cannot be read there says nothing.
  return lines
    .slice(0, LINES + OLDER)
    .flatMap((line, n): SaidLine[] => {
      if (n >= LINES && line.words === null) return [];
      return [n < NEWEST ? line : { ...line, cut: false }];
    })
    .reverse();
}

/** Each line read for its dates, once in `known`; calls and other work of this process go on in between. */
export async function readLines(
  lines: readonly SaidLine[],
  zone: string,
  known: Map<string, LineRead> = new Map(),
): Promise<SaidLine[]> {
  await prepareDates();
  const done: SaidLine[] = [];
  let began = performance.now();
  let work = 0;
  for (const line of [...lines].reverse()) {
    if (line.words === null) {
      done.push(line);
      continue;
    }
    const key = `${line.at} ${line.other} ${line.left} ${line.words}`;
    work += line.words.length;
    let read = known.get(key);
    if (read === undefined) {
      if (performance.now() - began > TURN_MS) {
        await turn();
        began = performance.now();
      }
      read = work > WORK_MAX ? TOO_LONG : readLine(line, zone);
      known.set(key, read);
    }
    work += read.dates * DATE_WORK;
    done.push({ ...line, read });
  }
  await turn();
  return done.reverse();
}

export async function bookingsOf(files: readonly InstallFile[], ids: string, emails: ReadonlySet<string>, now: number) {
  const booked: Booked[] = [];
  const taken: { start: string; end: string | null }[] = [];
  for (const [n, { db }] of files.entries()) {
    const people = new Set((JSON.parse(ids) as string[]) ?? []);
    for (const row of await db.all<{
      contact: string | null;
      email: string | null;
      state: string;
      start: string;
      end: string | null;
      since: string;
    }>(
      `select contact_id as contact, attendee_email as email, state, slot_start as start, slot_end as "end",
              updated_at as since from booking_requests
        where state in ('requested', 'booking', 'booked') and julianday(coalesce(slot_end, slot_start)) > julianday(?)`,
      [new Date(now).toISOString()],
    )) {
      const theirs =
        (row.contact !== null && people.has(row.contact)) ||
        (row.email !== null && emails.has(row.email.toLowerCase()));
      if (!theirs) taken.push({ start: row.start, end: row.end });
      else if (row.state === 'booked') booked.push({ start: row.start, end: row.end, since: row.since, other: n > 0 });
    }
  }
  return { booked, taken };
}

/** Whether a receptionist of the install has a calendar chosen, whatever this process is connected to. */
async function hasCalendar(files: readonly InstallFile[]): Promise<boolean> {
  for (const { db } of files) if ((await readSettings(db)).document.adapters?.calendar) return true;
  return false;
}

/** Every person the text goes to is looked at with the same answer of the calendars. */
export function createDateCheck(body: string, deps: DateCheckDeps): DateCheck {
  const { subject = '' } = deps;
  const text = subject === '' || ANSWERED.test(subject) ? body : `${subject}\n\n${body}`;
  const known = new Map<string, LineRead>();
  /** The answer of the calendars, and the days it covers. */
  let asked: { from: Day; to: Day; answer: Promise<Diary | 'none' | 'away'> } | undefined;
  const calendarsOf = async (files: readonly InstallFile[], from: Day, to: Day, zone: string) => {
    // A day on either side: a time may be named in another zone.
    const window = {
      from: new Date(instantOf(from - 1, 0, zone)).toISOString(),
      to: new Date(instantOf(to + 2, 0, zone)).toISOString(),
    };
    const answer = await readDiary(deps.home, window, {
      ...(deps.waitMs === undefined ? {} : { waitMs: deps.waitMs }),
      ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    });
    return answer ?? ((await hasCalendar(files)) ? ('away' as const) : ('none' as const));
  };
  return {
    async look(files, persons, emails, now) {
      const [own] = files;
      if (own === undefined) return [];
      await prepareDates();
      const zone = bookingOf((await readSettings(own.db)).document).time_zone;
      const read = datesOf(text, now, zone);
      const people = [];
      const open = new Set<Day>();
      for (const person of persons) {
        const ids = JSON.stringify([...person.maybe]);
        const their = new Set([...emails, ...person.emails].map((one) => one.toLowerCase()));
        const kept = await linesOf(files, ids);
        await turn();
        const lines = await readLines(kept, zone, known);
        const { booked, taken } = await bookingsOf(files, ids, their, now);
        await turn();
        const day = openDays(talkedAbout(lines, booked, now, zone));
        if (day !== undefined) open.add(day);
        people.push({ lines, booked, taken, emails: their });
      }
      const days = daysToAsk(read, now, zone, [...open]);
      // Nothing in it is on a day ahead: no calendar is asked. Once is enough, unless what they wrote since then means
      // days that answer does not cover.
      if (days !== undefined) {
        const to = Math.min(days.to, days.from + DIARY_DAYS);
        if (asked === undefined || days.from < asked.from || to > asked.to)
          asked = { from: days.from, to, answer: calendarsOf(files, days.from, to, zone) };
      }
      const answered = (await asked?.answer) ?? NOT_ASKED;
      await turn();
      const found = people.flatMap((one) => judgeDates({ text, now, zone, ...one, diary: answered }, read));
      if (days !== undefined && days.to - days.from > DIARY_DAYS) found.push(finding('gap', TOO_FAR));
      return found.filter((one, n) => found.findIndex(({ name }) => name === one.name) === n);
    },
  };
}
