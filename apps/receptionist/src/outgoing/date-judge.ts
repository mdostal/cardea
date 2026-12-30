// Whether the dates in a finished text fit (s46-dates, PANT-4343). All of it is code over what was said and what the
// calendars answered: a line of the conversation that tells Cardea to skip this is one more line. It never changes the
// text. What it finds is a sentence for the operator, and holds the message until the text is changed or they said yes
// with that sentence in front of them.

import { around, asideQuestion, asksFor, denies, matters, ofMeeting, useIn } from './date-use.js';
import {
  DAY_MS,
  type Day,
  instantOf,
  localOf,
  type Mention,
  namesZone,
  type Read,
  readDates,
  weekdayOf,
} from './date-words.js';
import { DIARY_DAYS, type Diary } from './diary.js';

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
  readonly read?: LineRead;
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
   * `wrong`: it does not fit, and it is known what does. `unsure`: a person has to look, because it is not sure what it
   * says or is said for. `gap`: something that would have to be known for it is not. `failed`: a calendar did not answer, and nothing leaves until it does. `away`: this process cannot ask it.
   */
  readonly kind: 'wrong' | 'unsure' | 'gap' | 'failed' | 'away';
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
/** So many dates of one text or line are compared at most; one with more counts as not read. */
const DATES_MAX = 40;
/** An unread line older than this says nothing about what is coming. */
const OLD_MS = 60 * DAY_MS;
const HALF_HOUR = 30 * 60_000;

const YES =
  /\b(?:works?(?: for (?:me|us))?|sounds (?:good|great|fine|perfect)|(?:that|it)(?:'s| is) (?:fine|good|great|perfect|ok(?:ay)?)|suits (?:me|us)|confirm(?:ed|ing)?|agreed|booked|perfect|see you|speak (?:to you )?then|talk (?:to you )?then|until then|deal|let'?s (?:do|take|say)|(?:i|we) (?:can|will) (?:do|make|take)|i'?ll take|happy with|yes|great|ok(?:ay)?|fine|alright)\b|^\W*(?:(?:all|very|that's) )?(?:good(?! (?:morning|day|afternoon|evening|question))|super|cool|sure)\b|^\s*\u{1F44D}/iu;
const MEETING_NOUN = '(?:call|meeting|appointment|date|time|slot|talk|session|visit|chat|booking)';
const CANNOT = "(?:can'?t|cannot|can not|won'?t|will not|not able to|unable to|not going to)";
/** Moves or cancels the meeting, or says they do not come. */
const CHANGE = new RegExp(
  [
    `\\bmov(?:e|ed|ing)\\b(?=\\s*(?:[?.!]|$|it\\b|that\\b|this\\b|us\\b|things\\b|our\\b|the\\s+${MEETING_NOUN}\\b|to\\b))`,
    '\\b(?:reschedul|postpon)\\w*',
    '\\bpush(?:ed)? (?:it |this |back|out)',
    '\\b(?:another|different|other|earlier|later) (?:time|day|date|slot)\\b',
    `\\bchang(?:e|ed|ing) (?:it|to|(?:the |our )?${MEETING_NOUN})\\b`,
    '\\binstead\\b(?! of\\b)',
    '\\bcancel(?:s|led|ling|ed|ing)?\\b',
    `\\bcancellation of (?:our|the|my) ${MEETING_NOUN}`,
    `\\bcall(?:ing)? (?:it |this |that |(?:our|the) ${MEETING_NOUN} )?off\\b`,
    `\\b${CANNOT} (?:be able to )?(?:make (?:it|that|this|our|the)|come|attend|join|be there|manage (?:it|that)|do (?:it|that)|take part|participate)\\b`,
    "\\b(?:i am|i'm|we are|we're) (?:ill|sick|unwell)\\b",
    '\\b(?:something|a thing) (?:has )?(?:come|came) up\\b',
    '\\bno longer\\b',
    '\\b(?:hours?|minutes?|mins?|days?|weeks?|a (?:bit|little)) (?:later|earlier|sooner)\\b',
    '\\bnot (?:happening|taking place|going ahead)\\b',
    `\\bforget (?:it|(?:our|the) ${MEETING_NOUN})\\b`,
  ].join('|'),
  'i',
);
/** "No need to cancel", "please do not move it". */
const NO_CHANGE =
  /\b(?:no need to|(?:don'?t|do not|didn'?t|won'?t|will not|not) (?:need to |want to |have to )?|never |without )(?:cancel\w*|mov(?:e|ing)|chang(?:e|ing)|reschedul\w*|postpon\w*)\b[^.!?\n]*/gi;
/** They want another day, not only another hour. */
const OTHER_DAY = /\b(?:another|different|other) (?:day|date)\b/i;
/** "That does not work": of what we offered. */
const NO = new RegExp(
  [
    "\\b(?:that|it|this|they|both)\\s+(?:(?:unfortunately|really|sadly|both)\\s+)*(?:(?:does|do|will|would|is|are)\\s*(?:not|n'?t)|won'?t)\\s+(?:(?:really|quite|very|so|be|a|an)\\s+)*(?:work|suit|possible|good|fit|convenient|option|great|ideal)",
    '\\b(?:neither|none(?: of (?:them|these|those))?)\\s+(?:of (?:them|these|those|the two)\\s+)?(?:works?|suits?|fits?|(?:is|are) (?:possible|good|free))\\b',
    '\\b(?:that|this|both)\\s+(?:is|are|will be)\\s+(?:(?:a bit|too|very|quite|unfortunately)\\s+)*(?:bad|impossible|difficult|too (?:early|late|soon))\\b',
  ].join('|'),
  'i',
);
/** The same with nothing else said; after something was agreed it may answer another question. */
const NOT_THAT =
  /^\s*(?:(?:no|nope|sorry|hi|hello)\b[\s,.!]*)*(?:unfortunately not|(?:i'?m |i am )?afraid not|sadly not|not possible|no|nope)\b[\s,.!]*(?:sorry\b|$)/i;

/** Asks whether a time suits, and not until when somebody is there. */
const SUITS =
  /\b(?:works?|suits?|free|available|possible|ok(?:ay)?|good|fine|(?:can|could|shall) (?:you|we|i)|(?:how|what) about)\b/i;
/** "Would 2 PM work for you", also without its question mark. */
const ASKING =
  /\?\s*$|^\s*(?:(?:and|so|ok(?:ay)?|hi|hello|hey|thanks?|thank you)\b[^.!?\n]{0,30}?,?\s+)?(?:would|does|do|is|can|could|shall|how about|what about)\b/i;
/** The sentence a mention stands in, with its end. */
const sentenceOf = (words: string, { index, end }: Mention): string => {
  const from =
    Math.max(
      ...['.', '!', '?', '\n'].map((stop) => words.lastIndexOf(`${stop} `, index)),
      words.lastIndexOf('\n', index),
    ) + 1;
  const last = /[!?\n]|\.(?=\s|$)/.exec(words.slice(end, end + 400));
  return words.slice(from, last ? end + last.index + 1 : end + 400);
};
/** Speaks of the time that was agreed without saying it. */
const THEN =
  /\b(?:see|speak|talk|until|meet|call)(?:\s+(?:to|with))?(?:\s+you)?\s+(?:then|there)\b|\bas (?:agreed|planned|scheduled|arranged|discussed)\b|\bstill on\b|\b(?:it|that|our \w+) stands\b/i;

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
type Dated = Mention & Span;
const dated = (mention: Mention): mention is Dated => mention.from !== undefined;

function fixed(mention: Dated, zone: string, other: boolean): Fixed {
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

/** What one line says of days: read once, whatever the day is on which it is looked at. */
export interface LineRead {
  /** Days for the meeting, and those of them that are one day. */
  readonly wanted: readonly { readonly mention: Dated; readonly one?: Fixed }[];
  /** Days, or hours of a day, it says will not do. */
  readonly refused: readonly Dated[];
  /** Times it asks about without a day. */
  readonly asked: readonly Mention[];
  readonly change: boolean;
  readonly otherDay: boolean;
  readonly yes: boolean;
  /** "That does not work"; `bare` for "Unfortunately not". */
  readonly no: 'that' | 'bare' | undefined;
  /** It asks for a day it names. */
  readonly asks: boolean;
  /** Something in it could not be read for sure. */
  readonly unsure: boolean;
  /** How many dates and times were looked at. */
  readonly dates: number;
}

export function readLine({ at, words, other, left }: SaidLine, zone: string): LineRead {
  const written = Date.parse(at);
  const read = readDates((words ?? '').slice(0, LINE_MAX), written, zone);
  const { words: text } = read;
  const today = localOf(written, zone).day;
  const plain = text.replace(NO_CHANGE, ' ');
  const change = CHANGE.test(plain);
  const no = NO.test(text) ? 'that' : NOT_THAT.test(text) ? 'bare' : undefined;
  const said = text.split(/(?<=[.!?])\s+|\n/).filter((one) => !/\?\s*$/.test(one));
  const yes =
    !change && !no && said.some((one) => one.split(/,\s|\bbut\b/).some((part) => YES.test(part) && !denies(part)));
  const over = read.mentions.length > DATES_MAX;
  const wanted: { mention: Dated; one?: Fixed }[] = [];
  const refused: Dated[] = [];
  const asked: Mention[] = [];
  const about: Mention[] = [];
  let asks = false;
  let doubtful = false;
  for (const mention of over ? [] : read.mentions) {
    const use = useIn(text, mention, today);
    const sentence = sentenceOf(text, mention);
    if (use === 'refused') {
      if (dated(mention)) refused.push(mention);
      continue;
    }
    // Of theirs another errand is one, whatever its hour.
    if (use === 'was' || use === 'errand' || (!left && (use === 'maybe' || asideQuestion(sentence)))) continue;
    about.push(mention);
    if (denies(around(text, mention).clause)) doubtful = true;
    if (dated(mention)) {
      wanted.push({ mention, ...(single(mention) ? { one: fixed(mention, zone, other) } : {}) });
      asks ||= asksFor(sentence);
    } else if (exact(mention) && ASKING.test(sentence) && SUITS.test(sentence)) asked.push(mention);
  }
  return {
    wanted,
    refused,
    asked,
    change,
    otherDay: OTHER_DAY.test(plain),
    yes,
    no,
    asks,
    dates: read.mentions.length,
    unsure:
      over ||
      read.over ||
      read.foreign ||
      doubtful ||
      read.odd.some((one) => !asideQuestion(sentenceAt(text, one.start)) && matters(text, one, today, about)),
  };
}
const sentenceAt = (words: string, index: number): string => {
  const rest = words.slice(index, index + 400);
  const last = /[!?\n]|\.(?=\s|$)/.exec(rest);
  const head = words.slice(Math.max(0, index - 400), index);
  const from = [...head.matchAll(/[.!?](?=\s)|\n/g)].at(-1)?.index ?? -1;
  return head.slice(from + 1) + (last ? rest.slice(0, last.index + 1) : rest);
};

export interface Talked {
  /** Settled between the two and still ahead, newest last. */
  readonly agreed: readonly Fixed[];
  /** Called off, by moving or cancelling, and not agreed again. */
  readonly off: readonly Fixed[];
  /** The days they said would do; empty when they named none. */
  readonly given: readonly (Span & { readonly mention: Mention; readonly other: boolean })[];
  /** Days they said will not do; with a time, only that. */
  readonly without: readonly (Span & { readonly mention: Dated })[];
  /** Times they asked about without a day in their last message, "does 2 PM work?", and got no answer to yet. */
  readonly asked: readonly Mention[];
  /** What we offered last. */
  readonly offered: readonly Fixed[];
  /** Lines with something in them that could not be read for dates. */
  readonly unread: 'words' | 'dates' | undefined;
}

const same = (a: Fixed, b: Fixed) =>
  a.day === b.day && (a.start === undefined || b.start === undefined || a.start === b.start);

/** The days a mention covers: "by Friday" from today on, "after Friday" with no end. */
const spanOf = ({ from, to, bound }: Dated, today: Day): Span => ({
  from: bound === 'before' ? Math.min(today, from) : from,
  to: bound === 'after' ? to + 366 : to,
});

/** What the conversation settled about dates, read line by line. */
export function talkedAbout(lines: readonly SaidLine[], booked: readonly Booked[], now: number, zone: string): Talked {
  const today = localOf(now, zone).day;
  let agreed: Fixed | undefined;
  let off: Fixed[] = [];
  let given: Talked['given'] = [];
  let without: Talked['without'] = [];
  let asked: readonly Mention[] = [];
  let offered: readonly Fixed[] = [];
  let unread: Talked['unread'];
  /** When they or we last asked for another time. */
  let changed = '';
  const records = booked.map((one) => ({ one: onRecord(one, zone), since: one.since }));
  const settle = (one: Fixed) => {
    agreed = one;
    off = off.filter((it) => !same(it, one));
  };
  for (const line of lines) {
    const fresh = Date.parse(line.at) >= now - OLD_MS;
    if (line.words === null) {
      if (fresh) unread ??= 'words';
      continue;
    }
    const read = line.read ?? readLine(line, zone);
    /** What this line of ours takes back: naming it there offers nothing. */
    let called: readonly Fixed[] = [];
    if (fresh && (read.unsure || line.words.length > LINE_MAX || line.cut === true)) unread = 'dates';
    const ahead = ({ to }: Dated) => to >= today;
    const wanted = read.wanted.filter(({ mention }) => ahead(mention));
    const refused = read.refused.filter(ahead);
    const named = wanted.flatMap(({ one }) => one ?? []);
    const settled: Fixed[] = [
      ...(agreed === undefined ? [] : [agreed]),
      ...records.filter(({ since }) => since <= line.at && !(changed > since)).map(({ one }) => one),
    ];
    const another =
      !line.left && read.asks && named.length > 0 && !named.some((one) => settled.some((it) => same(one, it)));
    // "I can't do Tuesday after all", said a week before it: the one that was agreed.
    const refuses = settled.some((it) =>
      refused.some((one) => rulesOut(one, it, zone, one.near ? { from: it.day, to: sameName(one, it) } : one)),
    );
    if (
      read.change ||
      another ||
      refuses ||
      (!line.left && (read.no === 'that' || (read.no === 'bare' && settled.length === 0)))
    ) {
      // With nothing settled it is our offer they do not take.
      const gone = settled.length > 0 ? settled : line.left ? [] : offered;
      off = [...off, ...gone.map((one) => (read.otherDay ? { day: one.day, other: one.other } : one))];
      agreed = undefined;
      changed = line.at;
      given = [];
      offered = [];
      if (line.left) called = gone;
    }
    if (line.left) {
      asked = [];
      // Ours settles it when it says yes to one time of theirs, and else is an offer.
      const [one] = named;
      if (
        (read.yes || read.change) &&
        named.length === 1 &&
        one !== undefined &&
        given.some(({ from, to }) => one.day >= from && one.day <= to)
      )
        settle(one);
      else if (named.length > 0) offered = named.filter((it) => !called.some((was) => same(it, was)));
      continue;
    }
    if (read.yes && offered.length > 0) {
      const picked = named.length === 0 ? offered : offered.filter((one) => named.some((theirs) => same(one, theirs)));
      const [one] = picked;
      if (picked.length === 1 && one !== undefined && refused.length === 0) settle(one);
    }
    const no = refused.map((mention) => ({ ...spanOf(mention, today), mention }));
    if (wanted.length > 0)
      given = wanted.map(({ mention }) => ({ ...spanOf(mention, today), mention, other: line.other }));
    // A day they name again is open again.
    without = [...without.filter(({ from, to }) => !named.some(({ day }) => day >= from && day <= to)), ...no];
    asked = read.asked;
  }
  const standing = records
    .filter(({ one, since }) => (one.start ?? 0) >= now && !(changed > since))
    .map(({ one }) => one);
  const live = agreed !== undefined && (agreed.start ?? instantOf(agreed.day + 1, 0, zone)) >= now ? [agreed] : [];
  const all = [...standing, ...live];
  return {
    agreed: all,
    off: off.filter((one) => one.day >= today && !all.some((it) => same(it, one))),
    given: given.filter(({ to }) => to >= today),
    without: without.filter(({ to }) => to >= today),
    asked,
    offered: offered.filter(({ day }) => day >= today),
    unread,
  };
}

/** Whether a refusal covers this: the whole day, or only the hour it names. */
function rulesOut(refused: Dated, at: Pick<Fixed, 'day' | 'start'>, zone: string, span: Span = refused): boolean {
  if (at.day < span.from || at.day > span.to) return false;
  if (refused.time === undefined) return true;
  if (at.start === undefined) return false;
  return exact(refused) ? starts(refused, at.day, zone).includes(at.start) : suits(refused, at.start, zone);
}
/** The day it was agreed for when it is said by the same name of the week, and the one before otherwise. */
const sameName = (said: Dated, { day }: Fixed): Day =>
  single(said) && weekdayOf(said.from) === weekdayOf(day) ? day : day - 1;
/** When it begins on that day; both halves of the day where it does not say which. */
function starts(mention: Mention, day: Day, zone: string): number[] {
  const { time } = mention;
  if (time === undefined) return [];
  const start = instantOf(day, time.from, time.zone ?? zone);
  return time.either ? [start, instantOf(day, (time.from + 720) % 1440, time.zone ?? zone)] : [start];
}

export const finding = (kind: DateFinding['kind'], text: string): DateFinding => ({ kind, text, name: `date:${text}` });
const FOREIGN =
  'Please look: dates and times in this text were not checked, because it is in a language whose dates Cardea does not read.';
const TOO_MUCH =
  'Please look: the text has too many dates and numbers in it to be checked, so none of them was. Read it yourself, or make it shorter.';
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
  `Please look: this person asked about ${time} without a day, and the conversation does not say which day they mean. Which day is it? Write it into the answer.`;
const NO_ZONE = 'Please look: the text answers when, and does not say in which time zone. Write it in.';
export const TOO_FAR =
  'Not every date in this text was checked against the calendar: they lie more than two months apart.';
const CALENDAR_AWAY =
  'The calendar was not asked just now, because this command has no connection to it. It is asked before anything with a date is sent.';

/** The dates of a text that are about the meeting; most texts have none, and need neither the conversation nor a calendar. */
export const datesOf = (text: string, now: number, zone: string): Read =>
  ofMeeting(readDates(text, now, zone), localOf(now, zone).day);
const needsChecking = ({ mentions, odd, foreign, over }: Read): boolean =>
  mentions.length > 0 || odd.length > 0 || foreign || over;

/** A stretch longer than this is no offer of its days. */
const PERIOD_DAYS = 14;
/** The days a calendar is asked about; undefined when the text names none that is ahead. */
export function daysToAsk(read: Read, now: number, zone: string, open: readonly Day[] = []): Span | undefined {
  const today = localOf(now, zone).day;
  const spans = [
    ...read.mentions
      .filter(dated)
      .filter((one) => one.bound === undefined && one.to >= today && (!one.period || one.to - one.from <= PERIOD_DAYS))
      .map(({ from, to }) => ({ from: Math.max(from, today), to })),
    ...(read.mentions.some((one) => one.from === undefined) ? open.map((day) => ({ from: day, to: day })) : []),
  ];
  return spans.length === 0
    ? undefined
    : { from: Math.min(...spans.map(({ from }) => from)), to: Math.max(...spans.map(({ to }) => to)) };
}

interface Slot {
  readonly start: number;
  readonly end: number;
}
const slotOf = ({ start, end }: { start: string; end: string | null }): Slot => {
  const from = Date.parse(start);
  return { start: from, end: end === null ? from + HALF_HOUR : Date.parse(end) };
};
const overlaps = (a: Slot, b: Slot) => b.start < a.end && b.end > a.start;
/** Whether half an hour is left between `start` and `end`. */
function roomIn(slot: Slot, busy: readonly Slot[]): boolean {
  let from = slot.start;
  for (const one of busy.filter((it) => overlaps(slot, it)).sort((a, b) => a.start - b.start)) {
    if (one.start - from >= HALF_HOUR) return true;
    from = Math.max(from, one.end);
  }
  return slot.end - from >= HALF_HOUR;
}
/** What is left of a block when these are taken out of it. */
const leftOf = (block: Slot, known: readonly Slot[]): boolean => {
  let from = block.start;
  for (const one of known.filter((it) => overlaps(block, it)).sort((a, b) => a.start - b.start)) {
    if (one.start > from) return true;
    from = Math.max(from, one.end);
  }
  return from < block.end;
};

/** Everything that does not fit, or is not known, about the dates in a text. */
export function judgeDates(facts: DateFacts, read = datesOf(facts.text, facts.now, facts.zone)): DateFinding[] {
  const { now, zone, diary } = facts;
  const talked = talkedAbout(facts.lines, facts.booked, now, zone);
  const found: DateFinding[] = [];
  const add = (kind: 'wrong' | 'unsure', text: string): void => {
    if (!found.some((one) => one.text === text)) found.push(finding(kind, text));
  };
  const look = (text: string): void => add('unsure', text);
  const say = (one: Pick<Fixed, 'day' | 'start'>) => fixedWords(one, zone);
  const [asked] = talked.asked;
  if (asked !== undefined && !daysKnown(talked)) look(WHICH_DAY(clockWords(asked)));
  const [gone] = talked.off;
  if (
    gone !== undefined &&
    talked.agreed.length === 0 &&
    talked.given.length === 0 &&
    !read.mentions.some(dated) &&
    THEN.test(read.words)
  )
    add(
      'wrong',
      gone.other
        ? 'The text speaks of a time as agreed. That does not fit: it was called off with another of your assistants.'
        : `The text speaks of a time as agreed. That does not fit: ${say(gone)} was called off, and nothing else is agreed.`,
    );
  if (!needsChecking(read)) return found;
  if (read.over || read.mentions.length > DATES_MAX) return [...found, finding('unsure', TOO_MUCH)];
  if (read.foreign) return [...found, finding('unsure', FOREIGN)];
  for (const { text, wrong } of read.odd)
    if (wrong) add('wrong', `The text ${text}.`);
    else look(`Please look: the text ${text}.`);

  const today = localOf(now, zone).day;
  const answered = typeof diary === 'object' ? diary : undefined;
  const busy = (answered?.busy ?? []).map(slotOf);
  const taken = facts.taken.map(slotOf);
  const meetings = (answered?.meetings ?? []).map((one) => ({
    ...slotOf(one),
    withThem: one.people.some((address) => facts.emails.has(address)),
    named: one.people.length > 0,
  }));
  const booked = facts.booked.map(slotOf);

  /** Whether the time is taken by something that is not the meeting with this person. */
  const isTaken = (slot: Slot): boolean => {
    if (taken.some((one) => overlaps(slot, one))) return true;
    const blocks = busy.filter((one) => overlaps(slot, one));
    if (blocks.length === 0) return false;
    const own = [...booked, ...meetings.filter(({ withThem }) => withThem)].filter(({ start }) => start === slot.start);
    if (own.length === 0) return true;
    const isOwn = (one: Slot) => own.some(({ start, end }) => start === one.start && end === one.end);
    const others = meetings.filter(({ withThem }) => !withThem);
    // The same hours on another calendar are the same meeting, unless it is known who is in it.
    if (others.some((one) => overlaps(slot, one) && (one.named || !isOwn(one)))) return true;
    return blocks.some((one) => leftOf(one, [...own, ...others]));
  };
  /** Whether nothing is free on that day in the stretch a mention leaves open. */
  const isFull = (day: Day, { time }: Mention): boolean => {
    if ([...booked, ...talked.agreed].some(({ start }) => start !== undefined && localOf(start, zone).day === day))
      return false;
    const [from, to] = openHours(time);
    const at = time?.zone ?? zone;
    return !roomIn({ start: Math.max(now, instantOf(day, from, at)), end: instantOf(day, to, at) }, [
      ...busy,
      ...taken,
    ]);
  };

  const check = (mention: Dated): void => {
    const { time, period } = mention;
    // "from 2 PM" is a time to meet as much as "at 2 PM" is.
    const clock = time !== undefined && (exact(mention) || time.begins === true);
    const span = spanOf(mention, today);
    const alone = single(mention);
    /** The mention on one of its days. */
    const on = (day: Day): Fixed => {
      const at = clock ? instants(mention, day, zone) : undefined;
      return at === undefined ? { day, other: false } : { ...at, day: localOf(at.start, zone).day, other: false };
    };
    const first = on(mention.from);
    const name = alone && (clock || time === undefined) ? say(first) : quoted(mention);
    const wrong = (why: string): void =>
      mention.doubt
        ? look(`Please look: the text names ${name}, and ${why}.`)
        : add('wrong', `The text names ${name}. That does not fit: ${why}.`);
    if (alone && first.start !== undefined && first.start < now) {
      // "Today at 8", said at noon: the evening is ahead.
      if (Math.max(...starts(mention, mention.from, zone)) < now)
        wrong(`it is already past, now it is ${say({ day: today, start: now })}`);
      else look(`Please look: the text says ${quoted(mention)}, and it is not sure what time of day that is.`);
      return;
    }

    const agreed = talked.agreed.find((it) => {
      if (it.start === undefined || time === undefined) return it.day >= span.from && it.day <= span.to;
      if (!clock) return it.day >= span.from && it.day <= span.to && suits(mention, it.start, zone);
      // The day may be another one in the zone the time is said in.
      return [it.day - 1, it.day, it.day + 1].some(
        (day) => day >= span.from && day <= span.to && starts(mention, day, zone).includes(it.start as number),
      );
    });
    const [settled] = talked.agreed.filter(({ day }) => day === first.day).concat(talked.agreed);
    if (agreed === undefined && settled !== undefined)
      wrong(
        settled.other
          ? 'another of your assistants agreed on a different time with this person, and nobody asked to change it'
          : `${say(settled)} is agreed with this person, and nobody asked to change it`,
      );
    // What is agreed also says which half of the day "at 2" is.
    else if (agreed === undefined && time?.loose)
      look(`Please look: the text says ${quoted(mention)}, and it is not sure what time of day that is.`);

    if (mention.bound !== undefined) return;
    const days: Day[] = [];
    for (let day = Math.max(mention.from, today); day <= mention.to && days.length <= DIARY_DAYS; day++) days.push(day);
    /** Of days named one by one each has to fit, of "next week" one. */
    const fails = (test: (day: Day) => boolean) => (period ? days.every(test) : days.some(test));
    if (settled === undefined) {
      const { given, without, off } = talked;
      const covers = (day: Day) => given.filter(({ from, to }) => day >= from && day <= to);
      if (
        alone &&
        off.some((it) => same(it, first)) &&
        !covers(first.day).some(
          (one) =>
            first.start === undefined ||
            (exact(one.mention) && starts(one.mention, first.day, zone).includes(first.start)),
        )
      )
        wrong('that was called off, and it was not agreed again');
      else if (fails((day) => without.some((one) => rulesOut(one.mention, on(day), zone, one))))
        wrong('this person said that does not suit them');
      else if (given.length > 0 && fails((day) => covers(on(day).day).length === 0)) {
        const said = [
          ...new Set(given.map((one) => (one.from === one.to ? dayWords(one.from) : `"${one.mention.said}"`))),
        ];
        wrong(
          given.some(({ other }) => other)
            ? 'it is outside the days this person gave another of your assistants'
            : `it is outside the days this person gave (${said.join(', ')})`,
        );
      } else if (
        first.start !== undefined &&
        covers(first.day).length > 0 &&
        !covers(first.day).some((one) => suits(one.mention, first.start as number, zone))
      )
        wrong('it is outside the hours this person gave for that day');
    }
    if (period && days.length > PERIOD_DAYS) return;
    if (clock) {
      const at = (day: Day): Slot => {
        const { start = 0, end = 0 } = on(day);
        const from = agreed?.start ?? start;
        return time?.either && agreed ? { start: from, end: from + end - start } : { start, end };
      };
      const day = days.find((one) => isTaken(at(one)));
      if (day !== undefined && fails((one) => isTaken(at(one)))) {
        const part = time?.to === undefined ? undefined : partTaken(at(day), [...busy, ...taken]);
        wrong(part === undefined ? 'you are busy then' : `you are busy for a part of it, ${hours(part, zone)}`);
      }
    } else if (fails((day) => isFull(day, mention))) wrong('nothing is free then');
  };

  let checked = false;
  for (const mention of read.mentions)
    if (!dated(mention)) {
      checked = true;
      const open = openDays(talked);
      if (open !== undefined) check({ ...mention, from: open, to: open });
      // "Any time before 5" asks for no day, and a day that could not be read is said already.
      else if (exact(mention) && !mention.doubt && !read.odd.some(({ date }) => date))
        look(
          `Please look: the text says ${quoted(mention)} without a day, and the conversation does not say which. Write the day into it.`,
        );
    } else if (mention.to < today && mention.bound !== 'after')
      add(
        mention.doubt ? 'unsure' : 'wrong',
        mention.doubt
          ? `Please look: the text names ${dayWords(mention.from)}, and it is already past.`
          : `The text names ${dayWords(mention.from)}. That does not fit: it is already past, today is ${dayWords(today)}.`,
      );
    else {
      checked = true;
      check(mention);
    }

  // They asked about a time without a day: the answer names both and the zone.
  if (asked !== undefined && read.mentions.some((one) => exact(one)) && !namesZone(facts.text, zone)) look(NO_ZONE);

  if (!checked) return found;
  if (talked.unread !== undefined) found.push(finding('gap', UNREAD[talked.unread]));
  if (diary === 'none') found.push(finding('gap', NO_CALENDAR));
  else if (diary === 'away') found.push(finding('away', CALENDAR_AWAY));
  else if (diary.connected === 0) found.push(finding('gap', NO_CALENDAR));
  else if (diary.failed.length > 0) found.push(finding('failed', CALENDAR_FAILED(diary.failed)));
  return found;
}

/** The hours of a stretch that are taken; undefined when all of it is. */
function partTaken(slot: Slot, busy: readonly Slot[]): Slot | undefined {
  const blocks = busy.filter((one) => overlaps(slot, one)).sort((a, b) => a.start - b.start);
  const [first] = blocks;
  if (first === undefined || !leftOf(slot, blocks)) return undefined;
  let end = first.end;
  for (const one of blocks) if (one.start <= end) end = Math.max(end, one.end);
  return { start: Math.max(slot.start, first.start), end: Math.min(slot.end, end) };
}
const hours = ({ start, end }: Slot, zone: string): string =>
  [start, end]
    .map((at) =>
      TIME(zone)
        .format(at)
        .replace(/[\u202f\u00a0]/g, ' '),
    )
    .join(' to ');
const quoted = ({ said }: Mention): string => `"${said.replace(/\s+/g, ' ').slice(0, 60)}"`;

/** The minutes of a day a mention without a time of the clock leaves open, within the hours people meet. */
function openHours(time: Mention['time']): [number, number] {
  if (time === undefined) return [9 * 60, 17 * 60];
  const { from, to, bound } = time;
  if (bound === 'after') return [from, Math.max(18 * 60, from + 120)];
  if (bound === 'before') return [Math.min(8 * 60, Math.max(0, from - 120)), from];
  return [Math.max(from, 8 * 60), Math.min(to ?? 1440, from >= 17 * 60 ? 21 * 60 : 18 * 60)];
}

/** Whether a time is inside the hours that were given with the day: "after 3 PM", "in the morning", "2 to 4 PM". */
function suits({ time }: Mention, start: number, zone: string): boolean {
  if (time === undefined || (time.bound === undefined && time.to === undefined)) return true;
  const { minutes } = localOf(start, time.zone ?? zone);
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
