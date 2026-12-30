// Whether the dates in a finished text fit (s46-dates, PANT-4343). All of it is code over what was said and what the
// calendars answered: a line of the conversation that tells Cardea to skip this is one more line. It never changes the
// text. What it finds is a sentence for the operator, and holds the message until the text is changed or they said yes
// with that sentence in front of them.

import { DAY_MS, type Day, instantOf, localOf, type Mention, namesZone, type Read, readDates } from './date-words.js';
import type { Diary } from './diary.js';

export interface SaidLine {
  readonly at: string;
  readonly left: boolean;
  /** Absent where the words were not kept. */
  readonly words: string | null;
  /** Of another receptionist: its dates count, and are not told. */
  readonly other: boolean;
  /** Only the first words are known. */
  readonly cut?: boolean;
  /** What `readLine` found in it, when that was done before. */
  readonly read?: Read;
}

/** A booking on record with this person. */
export interface Booked {
  readonly start: string;
  readonly end: string | null;
  /** When it was last changed: who asked for another time after that is no longer held to it. */
  readonly since: string;
  readonly other: boolean;
}

export interface DateFinding {
  /**
   * `wrong`: it does not fit, or it is not sure what it says. `gap`: something that would have to be known for it is
   * not. `failed`: a calendar did not answer, and nothing leaves until it does. `away`: this process cannot ask it.
   */
  readonly kind: 'wrong' | 'gap' | 'failed' | 'away';
  readonly text: string;
  /** How a mark names it. The same finding about another day is another one. */
  readonly name: string;
}

export interface DateFacts {
  readonly text: string;
  readonly now: number;
  readonly zone: string;
  /** Oldest first. */
  readonly lines: readonly SaidLine[];
  readonly booked: readonly Booked[];
  /** Times Cardea has promised or booked with other people. */
  readonly taken: readonly { readonly start: string; readonly end: string | null }[];
  /** This person's addresses. */
  readonly emails: ReadonlySet<string>;
  /** `none`: no calendar is connected. `away`: one is, and this process has no connection to it. */
  readonly diary: Diary | 'none' | 'away';
}

/** A line is read this far. */
export const LINE_MAX = 8_000;
/** An unread line older than this says nothing about what is coming. */
const OLD_MS = 60 * DAY_MS;
const HALF_HOUR = 30 * 60_000;

const YES =
  /\b(?:works?(?: for (?:me|us))?|sounds (?:good|great|fine|perfect)|(?:that|it)(?:'s| is) (?:fine|good|great|perfect|ok(?:ay)?)|suits (?:me|us)|confirm(?:ed|ing)?|agreed|booked|perfect|see you|speak (?:to you )?then|talk (?:to you )?then|until then|deal|let'?s (?:do|take|say)|(?:i|we) (?:can|will) (?:do|make|take)|i'?ll take|happy with|yes|great|ok(?:ay)?|fine)\b/i;
const CHANGE =
  /\b(?:move|moving|reschedul\w*|postpone\w*|push(?:ed)? (?:it |this |back|out)|another (?:time|day|date|slot)|different (?:time|day|date|slot)|other (?:time|day|date|slot)|change (?:the |our |it|to)|instead|(?:earlier|later) (?:date|time|day|slot)|cancel\w*|call (?:it )?off|can'?t make|cannot make|won'?t make|no longer|something came up)\b/i;

/** Asks whether a time suits, and not until when somebody is there. */
const SUITS =
  /\b(?:works?|suits?|free|available|possible|ok(?:ay)?|good|fine|(?:can|could|shall) (?:you|we|i)|(?:how|what) about)\b/i;
/** The sentence a mention stands in, with its end. */
const sentenceOf = (words: string, { index, said }: Mention): string => {
  const from =
    Math.max(
      ...['.', '!', '?', '\n'].map((end) => words.lastIndexOf(`${end} `, index)),
      words.lastIndexOf('\n', index),
    ) + 1;
  const end = /[!?\n]|\.(?=\s|$)/.exec(words.slice(index + said.length));
  return words.slice(from, end ? index + said.length + end.index + 1 : undefined);
};

/** Asks for another day without a word of change: "Can we do Thursday?", "Thursday is better". */
const RATHER = /\?|\b(?:better|prefer|rather)\b/i;

interface Span {
  readonly from: Day;
  readonly to: Day;
}
/** One day, with the instant when a time was named. */
export interface Fixed {
  readonly day: Day;
  readonly start?: number;
  readonly end?: number;
  readonly other: boolean;
}

const DATE = (zone: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone });
const TIME = (zone: string) =>
  new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' });
export const dayWords = (day: Day): string => DATE('UTC').format(day * DAY_MS);
export const fixedWords = ({ day, start }: Pick<Fixed, 'day' | 'start'>, zone: string): string =>
  start === undefined
    ? dayWords(day)
    : `${DATE(zone).format(start)}, ${TIME(zone)
        .format(start)
        .replace(/[\u202f\u00a0]/g, ' ')}`;

/** The instants a mention with one day and a time means; undefined for any other. */
export function instants(mention: Mention, day: Day, zone: string): { start: number; end: number } | undefined {
  const { time } = mention;
  if (time === undefined) return undefined;
  const at = time.zone ?? zone;
  const start = instantOf(day, time.from, at);
  return { start, end: time.to === undefined ? start + HALF_HOUR : instantOf(day, time.to, at) };
}
/** A time of the clock, and no part of the day or "after three". */
const exact = ({ time }: Mention): boolean =>
  time !== undefined && time.bound === undefined && (time.to === undefined || time.to - time.from <= 4 * 60);
const single = (mention: Mention): mention is Mention & Span =>
  mention.from !== undefined && mention.from === mention.to && mention.bound === undefined;

function fixed(mention: Mention & Span, zone: string, other: boolean): Fixed {
  const at = exact(mention) ? instants(mention, mention.from, zone) : undefined;
  return {
    day: at === undefined ? mention.from : localOf(at.start, zone).day,
    ...(at === undefined ? {} : { start: at.start, end: at.end }),
    other,
  };
}

function onRecord({ start, end, other }: Booked, zone: string): Fixed {
  const at = Date.parse(start);
  return { day: localOf(at, zone).day, start: at, end: end === null ? at + HALF_HOUR : Date.parse(end), other };
}

export interface Talked {
  /** Settled between the two and still ahead, newest last. */
  readonly agreed: readonly Fixed[];
  /** The days they said would do; empty when they named none. */
  readonly given: readonly (Span & { readonly mention: Mention; readonly other: boolean })[];
  /** Days they said will not do. */
  readonly without: readonly Span[];
  /** Times they asked about without a day in their last message, "does 2 PM work?", and got no answer to yet. */
  readonly asked: readonly Mention[];
  /** What we offered last. */
  readonly offered: readonly Fixed[];
  /** Lines with something in them that could not be read for dates. */
  readonly unread: 'words' | 'dates' | undefined;
}

export const readLine = ({ at, words }: SaidLine, zone: string): Read =>
  readDates((words ?? '').slice(0, LINE_MAX), Date.parse(at), zone);

/** What the conversation settled about dates, read line by line. */
export function talkedAbout(lines: readonly SaidLine[], booked: readonly Booked[], now: number, zone: string): Talked {
  const today = localOf(now, zone).day;
  let agreed: Fixed | undefined;
  let given: Talked['given'] = [];
  let without: Span[] = [];
  let asked: Mention[] = [];
  let offered: Fixed[] = [];
  let unread: Talked['unread'];
  /** When they or we last asked for another time. */
  let changed = '';
  const same = (a: Fixed, b: Fixed) =>
    a.day === b.day && (a.start === undefined || b.start === undefined || a.start === b.start);
  for (const line of lines) {
    const fresh = Date.parse(line.at) >= now - OLD_MS;
    if (line.words === null) {
      if (fresh) unread ??= 'words';
      continue;
    }
    const words = line.words.slice(0, LINE_MAX);
    const read = line.read ?? readLine(line, zone);
    if (fresh && (read.foreign || read.odd.length > 0 || line.words.length > LINE_MAX || line.cut === true))
      unread = 'dates';
    const ahead = read.mentions.filter((one) => !one.over && (one.to === undefined || one.to >= today));
    const days = ahead.filter((one): one is Mention & Span => one.from !== undefined);
    const wanted = days.filter((one) => !one.not);
    const named = wanted.filter(single).map((one) => fixed(one, zone, line.other));
    const change = CHANGE.test(words);
    const yes = YES.test(words) && !change && !/\?\s*$/.test(words.trim());
    const settled = [
      ...(agreed === undefined ? [] : [agreed]),
      ...booked.filter(({ since }) => since <= line.at).map((one) => onRecord(one, zone)),
    ];
    const another = named.length > 0 && !named.some((one) => settled.some((it) => same(one, it)));
    if (change || (!line.left && another && RATHER.test(words))) {
      agreed = undefined;
      changed = line.at;
    }
    if (line.left) {
      asked = [];
      // Ours settles it when it says yes to one time of theirs, and else is an offer.
      const [one] = named;
      if (
        yes &&
        named.length === 1 &&
        one !== undefined &&
        given.some(({ from, to }) => one.day >= from && one.day <= to)
      )
        agreed = one;
      else if (named.length > 0) offered = named;
      continue;
    }
    if (yes && offered.length > 0) {
      const picked = named.length === 0 ? offered : offered.filter((one) => named.some((theirs) => same(one, theirs)));
      const [one] = picked;
      if (picked.length === 1 && one !== undefined && !days.some(({ not }) => not)) agreed = one;
    }
    if (days.length > 0) {
      const no = days.filter((one) => one.not).map(({ from, to }) => ({ from, to }));
      if (wanted.length > 0) {
        given = wanted.map((mention) => {
          const { from, to, bound } = mention;
          return {
            from: bound === 'before' ? today : from,
            to: bound === 'after' ? to + 366 : to,
            mention,
            other: line.other,
          };
        });
        without = no;
      } else without = [...without, ...no];
    }
    asked = ahead.filter((one) => {
      const sentence = sentenceOf(words, one);
      return one.from === undefined && !one.not && exact(one) && sentence.trim().endsWith('?') && SUITS.test(sentence);
    });
  }
  const standing = booked
    .filter(({ start, since }) => Date.parse(start) >= now && !(changed > since))
    .map((one) => onRecord(one, zone));
  const live = agreed !== undefined && (agreed.start ?? instantOf(agreed.day + 1, 0, zone)) >= now ? [agreed] : [];
  return {
    agreed: [...standing, ...live],
    given: given.filter(({ to }) => to >= today),
    without: without.filter(({ to }) => to >= today),
    asked,
    offered: offered.filter(({ day }) => day >= today),
    unread,
  };
}

export const finding = (kind: DateFinding['kind'], text: string): DateFinding => ({ kind, text, name: `date:${text}` });
const FOREIGN = 'Dates and times in this text were not checked: it is in a language whose dates Cardea does not read.';
const NO_CALENDAR = 'The date in this text was not checked against a calendar, because none is connected.';
const UNREAD: Record<'words' | 'dates', string> = {
  words:
    'The date in this text was not checked against everything that was said: the words of an earlier message or call were not kept.',
  dates:
    'The date in this text was not checked against everything that was said: an earlier message has something in it that Cardea cannot read as a date for sure.',
};
export const CALENDAR_FAILED = (names: readonly string[]) =>
  `${names.join(' and ')} could not be read just now, so it is not known whether the time in this text is free. Nothing with a date goes out until it can be. Look at the connection under Calendar, then try again.`;
/** They asked about a time, and nobody can know of which day: the operator is asked, and they are not. */
const WHICH_DAY = (time: string) =>
  `This person asked about ${time} without a day, and the conversation does not say which day they mean. Which day is it? Write it into the answer.`;
const NO_ZONE = 'The text answers when, and does not say in which time zone. Write it in.';
export const TOO_FAR =
  'Not every date in this text was checked against the calendar: they lie more than two months apart.';
const CALENDAR_AWAY =
  'The calendar was not asked just now, because this command has no connection to it. It is asked before anything with a date is sent.';

/** Whether anything in the text needs the conversation and a calendar; most texts do not. */
export const datesOf = (text: string, now: number, zone: string): Read => readDates(text, now, zone);
export const needsChecking = ({ mentions, odd, foreign }: Read): boolean =>
  mentions.length > 0 || odd.length > 0 || foreign;

/** The days a calendar is asked about; undefined when the text names none that is ahead. */
export function daysToAsk(read: Read, now: number, zone: string, open: readonly Day[] = []): Span | undefined {
  const today = localOf(now, zone).day;
  const days = [
    ...read.mentions
      .filter(single)
      .filter((one) => !one.over && !one.not && one.from >= today)
      .map(({ from }) => from),
    ...(read.mentions.some((one) => one.from === undefined) ? open : []),
  ];
  return days.length === 0 ? undefined : { from: Math.min(...days), to: Math.max(...days) };
}

const overlaps = (a: { start: number; end: number }, b: { start: string; end: string | null }) => {
  const start = Date.parse(b.start);
  return start < a.end && (b.end === null ? start + HALF_HOUR : Date.parse(b.end)) > a.start;
};

/** Everything that does not fit, or is not known, about the dates in a text. */
export function judgeDates(facts: DateFacts, read = datesOf(facts.text, facts.now, facts.zone)): DateFinding[] {
  const { now, zone, diary } = facts;
  const talked = talkedAbout(facts.lines, facts.booked, now, zone);
  const found: DateFinding[] = [];
  const wrong = (text: string) => found.push(finding('wrong', text));
  const [asked] = talked.asked;
  if (asked !== undefined && !daysKnown(talked)) wrong(WHICH_DAY(clockWords(asked)));
  if (!needsChecking(read)) return found;
  if (read.foreign) return [...found, finding('wrong', FOREIGN)];
  for (const odd of read.odd) wrong(`The text ${odd}.`);

  const today = localOf(now, zone).day;
  const say = (one: Pick<Fixed, 'day' | 'start'>) => fixedWords(one, zone);
  let dated = false;
  for (const mention of read.mentions) {
    if (mention.over || mention.not) continue;
    const said = `"${mention.said.replace(/\s+/g, ' ').slice(0, 60)}"`;
    if (mention.from === undefined) {
      dated = true;
      const open = openDays(talked);
      if (open === undefined)
        wrong(`The text says ${said} without a day, and the conversation does not say which. Write the day into it.`);
      else if (exact(mention)) check({ ...mention, from: open, to: open });
      continue;
    }
    if (mention.to !== undefined && mention.to < today) {
      wrong(`The text names ${dayWords(mention.from)}, which is already past.`);
      continue;
    }
    if (!single(mention)) continue;
    dated = true;
    check(mention);
  }

  function check(mention: Mention & { from: Day; to: Day }): void {
    const at = fixed(mention, zone, false);
    if (at.start !== undefined && at.start < now)
      return void wrong(`The text names ${say(at)}, which is already past.`);
    const [settled] = talked.agreed.filter((one) => one.day === at.day).concat(talked.agreed);
    const known = talked.agreed.find(
      (one) => one.day === at.day && (at.start === undefined || one.start === undefined || one.start === at.start),
    );
    if (settled !== undefined && known === undefined)
      wrong(
        settled.other
          ? `The text names ${say(at)}, but another of your assistants agreed on a different time with this person, and nobody asked to change it.`
          : `The text names ${say(at)}, but ${say(settled)} is agreed with this person, and nobody asked to change it.`,
      );
    else if (settled === undefined) {
      const out = talked.without.some(({ from, to }) => at.day >= from && at.day <= to);
      const fits = talked.given.filter(({ from, to }) => at.day >= from && at.day <= to);
      const days = [
        ...new Set(talked.given.map((one) => (one.from === one.to ? dayWords(one.from) : `"${one.mention.said}"`))),
      ];
      const hidden = talked.given.some(({ other }) => other);
      if (out) wrong(`The text names ${say(at)}, a day this person said does not suit them.`);
      else if (talked.given.length > 0 && fits.length === 0)
        wrong(
          hidden
            ? `The text names ${say(at)}, which is outside the days this person gave another of your assistants.`
            : `The text names ${say(at)}, which is outside the days this person gave (${days.join(', ')}).`,
        );
      else if (at.start !== undefined && fits.length > 0 && !fits.some((one) => suits(one.mention, at, zone)))
        wrong(`The text names ${say(at)}, which is outside the hours this person gave for that day.`);
    }
    // A time on record with this person is theirs, not somebody else's.
    if (at.start === undefined || at.end === undefined) return;
    if (facts.booked.some((one) => Date.parse(one.start) === at.start)) return;
    const slot = { start: at.start, end: at.end };
    const theirs = typeof diary === 'object' ? diary.meetings.filter((one) => overlaps(slot, one)) : [];
    const withThem =
      theirs.length > 0 &&
      theirs.some((one) => Date.parse(one.start) === slot.start) &&
      theirs.every(({ people }) => people.some((one) => facts.emails.has(one)));
    const busy = typeof diary === 'object' && diary.busy.some((one) => overlaps(slot, one)) && !withThem;
    if (busy || facts.taken.some((one) => overlaps(slot, one)))
      wrong(`The text names ${say(at)}, and you are busy then.`);
  }

  // They asked about a time without a day: the answer names both and the zone.
  if (asked !== undefined && read.mentions.some((one) => exact(one)) && !namesZone(facts.text, zone)) wrong(NO_ZONE);

  if (!dated) return found;
  if (talked.unread !== undefined) found.push(finding('gap', UNREAD[talked.unread]));
  if (diary === 'none') found.push(finding('gap', NO_CALENDAR));
  else if (diary === 'away') found.push(finding('away', CALENDAR_AWAY));
  else if (diary.connected === 0) found.push(finding('gap', NO_CALENDAR));
  else if (diary.failed.length > 0) found.push(finding('failed', CALENDAR_FAILED(diary.failed)));
  return found.filter((one, n) => found.findIndex(({ name }) => name === one.name) === n);
}

/** Whether a time is inside the hours that were given with the day: "after 3 PM", "in the morning", "2 to 4 PM". */
function suits(mention: Mention, at: Fixed, zone: string): boolean {
  const { time } = mention;
  if (time === undefined || (time.bound === undefined && time.to === undefined) || at.start === undefined) return true;
  const { minutes } = localOf(at.start, time.zone ?? zone);
  if (time.bound === 'after') return minutes >= time.from;
  if (time.bound === 'before') return minutes < time.from;
  return minutes >= time.from && minutes < (time.to ?? 1440);
}

/** Whether the conversation says which days a time without a day may mean. */
export const daysKnown = ({ agreed, given, offered }: Talked): boolean =>
  agreed.length > 0 || given.length > 0 || offered.length > 0;
/** A time of the clock as we write it, never in their words. */
const clockWords = ({ time }: Mention): string => {
  const minutes = time?.from ?? 0;
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
};

/** The one day a time without a day can only mean; undefined when there are several, or none. */
export function openDays({ agreed, given, offered }: Talked): Day | undefined {
  for (const days of [
    agreed.map(({ day }) => day),
    given.flatMap(({ from, to }) => (from === to ? [from] : [from, to])),
    offered.map(({ day }) => day),
  ]) {
    const all = new Set(days);
    if (all.size > 0) return all.size === 1 ? [...all][0] : undefined;
  }
  return undefined;
}
