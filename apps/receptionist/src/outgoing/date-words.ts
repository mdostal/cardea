// Reads dates and times in a text (s46-dates, PANT-4343). In code, and in English only: that is the language of
// Cardea's own words. Everything that can be a day or a time ends in one of three ways: it is read; it is clearly
// something else (`date-other.ts`); or it comes back as `odd`, with the reason. Nothing is dropped without a word and
// nothing is guessed. What a date is said for (a proposal, a refusal, something that was) is not decided here but in
// `date-use.ts`. A text in another language is said to be one. Every date is meant at the moment the line was written.
import { COUNTED, OTHER_THING, spelled, withoutOthers } from './date-other.js';

/** A day as a number: days since 1970, in the zone the line is read in. */
export type Day = number;
export const DAY_MS = 86_400_000;
export const dayOf = (y: number, m: number, d: number): Day => Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
const partsOf = (day: Day) => {
  const at = new Date(day * DAY_MS);
  return { y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate() };
};
/** 0 is Sunday. */
export const weekdayOf = (day: Day): number => new Date(day * DAY_MS).getUTCDay();

const LOCAL = new Map<string, Intl.DateTimeFormat>();
/** The day and the minute of the day of an instant in a zone. */
export function localOf(ms: number, zone: string): { day: Day; minutes: number } {
  let format = LOCAL.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    LOCAL.set(zone, format);
  }
  const at = Object.fromEntries(format.formatToParts(new Date(ms)).map(({ type, value }) => [type, Number(value)]));
  return {
    day: dayOf(at.year ?? 0, at.month ?? 0, at.day ?? 0),
    minutes: ((at.hour ?? 0) % 24) * 60 + (at.minute ?? 0),
  };
}
/** The instant of a minute of a day in a zone; like `zonedInstant`, over the formatter kept above, since a line can name many. */
export function instantOf(day: Day, minutes: number, zone: string): number {
  const wall = day * DAY_MS + minutes * 60_000;
  let guess = wall;
  for (let n = 0; n < 3; n++) {
    const seen = localOf(guess, zone);
    const apart = wall - (seen.day * DAY_MS + seen.minutes * 60_000);
    if (apart === 0) break;
    guess += apart;
  }
  return guess;
}

export type Bound = 'before' | 'after';

export interface Clock {
  /** Minutes of the day, as said. */
  readonly from: number;
  readonly to?: number;
  readonly bound?: Bound;
  /** The zone it names itself. */
  readonly zone?: string;
  /** "from 2 PM": it begins then. */
  readonly begins?: true;
  /** "at 2": the half of the day is not said. `from` is the one in ordinary hours; an agreed time may be the other. */
  readonly either?: true;
  /** "at 7": neither half, or both, lie in ordinary hours, so nobody can say which is meant. */
  readonly loose?: true;
}

/** One date or time of a text. */
export interface Mention {
  /** The words, as they stand there. */
  readonly said: string;
  readonly index: number;
  /** Where the words around it begin and end: with all days of "Tuesday or Wednesday", or the time alone when that stands in another clause. */
  readonly start: number;
  readonly end: number;
  /** The days it may mean, both counted in; absent for a time without a day. */
  readonly from?: Day;
  readonly to?: Day;
  readonly bound?: Bound;
  readonly time?: Clock;
  /** Said as over ("yesterday", "last Tuesday"). */
  readonly over?: boolean;
  /** A stretch of which one day is meant ("next week", "in April"), and not each. */
  readonly period?: boolean;
  /** Said by its nearness alone ("on Friday", "this morning"): the same words are used for the one that was. */
  readonly near?: boolean;
  /** It may be said for something else than the meeting: what does not fit is then asked, and not stated. */
  readonly doubt?: boolean;
}

/** Something that looks like a date or a time and is not surely understood. */
export interface Odd {
  /** It goes after "the text". */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** A date or a time for sure, only not which one; without it, it may be neither. */
  readonly date: boolean;
  /** It is known what is written there, and it is wrong. */
  readonly wrong?: boolean;
}

export interface Read {
  readonly mentions: readonly Mention[];
  readonly odd: readonly Odd[];
  /** Written in another language, with something in it that may be a date or a time. */
  readonly foreign: boolean;
  /** Too much in it to be read while calls are running: nothing of it was. */
  readonly over: boolean;
  /** What was read, without what is quoted; every place in it is that of the text. */
  readonly words: string;
}

/** So much of a text is read at most: calls share this process. */
export const TEXT_MAX = 20_000;
/** So many numbers and names of days, months and hours at most. */
export const MARKS_MAX = 300;
const MARK =
  /\d+|\b(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|today|tomorrow|yesterday|tonight|week|fortnight|month|noon|midday|midnight|morning|afternoon|evening|night|half|quarter|day|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twel|on|at|in|between|from)[a-z]*/gi;
function overfull(text: string): boolean {
  MARK.lastIndex = 0;
  let n = 0;
  while (MARK.test(text)) if (++n > MARKS_MAX) return true;
  return n > 0 && text.length > TEXT_MAX;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const at3 = (names: readonly string[], word: string) =>
  names.findIndex((name) => name.startsWith(word.slice(0, 3).toLowerCase()));

// "sun", "sat", "march" and "may" are words of their own: these count only with a capital, or right beside a number.
const WD_LONG = `(?:${WEEKDAYS.map(spelled).join('|')})`;
const WD = `(?:${WD_LONG}|(?:${['mon', 'tues', 'tue', 'weds', 'wed', 'thurs', 'thur', 'thu', 'fri'].map(spelled).join('|')}|Sat|SAT|Sun|SUN)(?![A-Za-z])\\.?)`;
const MON_LONG = MONTHS.map((name) =>
  name === 'march' || name === 'may' ? spelled(name).replace(`${name}|`, '') : spelled(name),
);
const MON_SHORT = ['jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sept', 'sep', 'oct', 'nov', 'dec'].map(spelled);
const MON = `(?:${MON_LONG.join('|')}|(?:${MON_SHORT.join('|')})(?![A-Za-z])\\.?)`;
/** Beside a number of a day. */
const MON_DATED = `(?:march|${MON})`;
const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
  'twentieth',
];
const ORDINAL = `(?:(?:[Tt]wenty|[Tt]hirty)[- ](?:${ORDINALS.slice(0, 9).join('|')})|[Tt]hirtieth|${[...ORDINALS]
  .reverse()
  .map((name) => `[${name.charAt(0).toUpperCase()}${name.charAt(0)}]${name.slice(1)}`)
  .join('|')})\\b`;
const FIGURE = '(?:[12]\\d|3[01]|0?[1-9])(?!\\d)(?:st|nd|rd|th)?';
const NTH = `(?:${FIGURE}|${ORDINAL})`;
/** The number of a day, written either way. */
const nth = (word: string): number => {
  const figure = Number.parseInt(word, 10);
  if (!Number.isNaN(figure)) return figure;
  const [last = '', tens] = word.toLowerCase().split(/[- ]/).reverse();
  if (last === 'thirtieth') return 30;
  return (tens === 'twenty' ? 20 : tens === 'thirty' ? 30 : 0) + ORDINALS.indexOf(last) + 1;
};
const YEAR = "(?:(?:,?\\s+|-|\\.\\s?)(20\\d{2})|\\s+'(\\d{2}))?(?!\\d)";
/** Between the number and the month: "11 March", "11th of March", "11-Mar", "11March". */
const OF = '(?:\\s+(?:of\\s+)?|\\s*[-./]\\s*|)';
const NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  a: 1,
  an: 1,
};
const NUM = '(?:\\d{1,2}|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const numberOf = (word: string) => NUMBERS[word.toLowerCase()] ?? Number(word);
const HOUR_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
/** What may follow a day or an hour that stands alone; before any other word the number may count something. */
const GOES_ON =
  'on|or|and|to|if|is|was|works?|would|will|sharp|instead|then|suits?|looks?|sounds?|seems?|for|with|please|but|in|at|that|may|might|could|should|can|does|it|we|i|you|though|again|also|only|next|this|tomorrow|today|ok|okay|fine|good|great|possible|free|as|when|because|so|both|unless|until|not|than';

/** Zones as people write them; one with two meanings (IST, BST in Asia) is not here and counts as not understood. */
const ZONES: Record<string, string> = {
  UTC: 'UTC',
  GMT: 'UTC',
  ET: 'America/New_York',
  EST: 'America/New_York',
  EDT: 'America/New_York',
  CT: 'America/Chicago',
  CDT: 'America/Chicago',
  CST: 'America/Chicago',
  MT: 'America/Denver',
  MST: 'America/Denver',
  MDT: 'America/Denver',
  PT: 'America/Los_Angeles',
  PST: 'America/Los_Angeles',
  PDT: 'America/Los_Angeles',
  CET: 'Europe/Berlin',
  CEST: 'Europe/Berlin',
  EET: 'Europe/Helsinki',
  EEST: 'Europe/Helsinki',
  BST: 'Europe/London',
  EASTERN: 'America/New_York',
  CENTRAL: 'America/Chicago',
  MOUNTAIN: 'America/Denver',
  PACIFIC: 'America/Los_Angeles',
};
const ZONE_NAMES: Record<string, string> = {
  'central european': 'Europe/Berlin',
  'eastern european': 'Europe/Helsinki',
  'greenwich mean': 'UTC',
  'coordinated universal': 'UTC',
  'united kingdom': 'Europe/London',
  uk: 'Europe/London',
  london: 'Europe/London',
};
/** In full, so that it is one wherever it stands. */
const ZONE_FULL =
  '(?:(?:Central European|Eastern European|Greenwich Mean|Coordinated Universal|United Kingdom|UK|London)(?:\\s+(?:Standard|Summer))?\\s+[Tt]ime|(?:Eastern|Central|Mountain|Pacific)(?:\\s+(?:Standard|Daylight))?\\s+[Tt]ime)\\b';
const ZONE_SHORT =
  '(?:(?:UTC|GMT)\\s?[+-]\\s?\\d{1,2}(?::?\\d{2})?|(?:UTC|GMT|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT|CEST|CET|EEST|EET|BST)\\b)';
const ZONE_WORDS = `(?:${ZONE_FULL}|${ZONE_SHORT}|(?:Eastern|Central|Mountain|Pacific)\\b(?!\\s+(?!Time|Or|And|On|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\b)[A-Z][a-z]))`;
/** One we do not know: "Gulf Standard Time", "in Singapore Time". */
const ANY_ZONE =
  /\b(?:in\s+)?[A-Z][a-z]+(?:\s[A-Z][a-z]+){0,3}\s(?:Standard|Summer|Daylight)\s[Tt]ime\b|\bin\s+[A-Z][a-z]+(?:\s[A-Z][a-z]+){0,3}\s[Tt]ime\b|\b(?:your|their|his|her|local)\s(?:local\s)?time\b(?=\s*[.,;:!)]|\s*$)/gm;
/** Right after a time and none of the above: `9 AM IST`, `9 AM Dubai time`. */
const OTHER_ZONE =
  /^\s*,?\s*\(?(?:(?:your|their|his|her|local)\s+(?:local\s+)?time\b|(?!AM\b|PM\b|OK\b|TBC\b|TBD\b)[A-Z]{2,4}T\b|[A-Z]{1,2}ST\b|[A-Z][a-z]+(?:\s[A-Z][a-z]+){0,3}\s+[Tt]ime\b)/;

const OWN = new Map<string, RegExp>();
/** The names of the zone the text is read in, where they are not among those above: they add nothing to a time. */
function ownNames(zone: string): RegExp {
  let names = OWN.get(zone);
  if (names === undefined) {
    const known = new RegExp(`^${ZONE_FULL}$`);
    const said = (['longGeneric', 'long'] as const).flatMap((style) =>
      [0, 6].map(
        (month) =>
          new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: style })
            .formatToParts(new Date(Date.UTC(2026, month, 1)))
            .find(({ type }) => type === 'timeZoneName')?.value ?? '',
      ),
    );
    const own = [...new Set(said)].filter((name) => / Time$/.test(name) && !known.test(name));
    names =
      own.length === 0
        ? /(?!)/g
        : new RegExp(`\\b(?:${own.map((name) => name.replace(/\W/g, '\\$&')).join('|')})\\b`, 'g');
    OWN.set(zone, names);
  }
  return names;
}

/** Whether a text names the zone its times are in. */
export const namesZone = (text: string, zone: string): boolean =>
  text.search(ownNames(zone)) >= 0 || new RegExp(`\\b(?:${ZONE_FULL}|${ZONE_SHORT})`).test(text);

function zoneOf(words: string): string | undefined {
  const offset = /^(?:UTC|GMT)\s?([+-])\s?(\d{1,2})(?::?(\d{2}))?$/.exec(words);
  if (offset) {
    if (Number(offset[2]) > 14) return undefined;
    // `Etc/` counts the other way round, and only in whole hours.
    if (Number(offset[3] ?? 0) !== 0) return `${offset[1]}${String(offset[2]).padStart(2, '0')}:${offset[3]}`;
    const hours = Number(offset[2]);
    return hours === 0 ? 'UTC' : `Etc/GMT${offset[1] === '+' ? '-' : '+'}${hours}`;
  }
  const name = /^(.+?)(?:\s+(?:standard|summer))?\s+time$/.exec(words.toLowerCase().replace(/\s+/g, ' '))?.[1] ?? '';
  return ZONE_NAMES[name] ?? ZONES[(words.split(/\s/)[0] ?? '').toUpperCase()];
}

/** The first of `text` replaced by as many blanks, so that every other place stays where it was. */
const TAKEN = '\u0001';
const blank = (n: number, by = TAKEN) => by.repeat(n);

interface DayFound {
  index: number;
  end: number;
  said: string;
  from: Day;
  to: Day;
  bound?: Bound;
  over?: boolean;
  /** Opening hours and the like: "Mondays", "every Friday". */
  each?: boolean;
  period?: boolean;
  near?: boolean;
}
interface TimeFound {
  index: number;
  end: number;
  said: string;
  clock: Clock;
}

const NAMED_PARTS: Record<string, readonly [number, number]> = {
  morning: [0, 12 * 60],
  afternoon: [12 * 60, 18 * 60],
  evening: [17 * 60, 24 * 60],
  night: [18 * 60, 24 * 60],
  lunch: [11 * 60, 14 * 60],
  beforelunch: [0, 13 * 60],
  afterlunch: [12 * 60, 24 * 60],
};

/** Words of ours, to tell English from the rest where nothing else does. */
const ENGLISH = new Set(
  'the and you your is are for with that this have has we our will would can could please thanks thank hello hi it of to at on in be not if or from do does yes no my me us i as by about there here what when which how best regards looking forward meeting call time work works see any an let know dear'.split(
    ' ',
  ),
);
const OTHERS = new Set(
  'der die das und ist nicht wir sie ihr ihnen für mit auf den dem ein eine einen zu um bitte danke hallo oder passt geht uhr am le la les et est nous vous votre pour avec sur une des du je pas merci bonjour ou au à el los las y es con para por una usted gracias hola que qué se su nos il lo gli per che sono grazie ciao alle o os às você obrigado olá não com het een en van niet wij jullie voor met dank hallo op och är vi ni för med tack hej på det jag og ikke til takk hei tak nie jest dla dziękuję cześć na z o w dobrze ve için bir teşekkürler merhaba şi este pentru mulțumesc bună saat om uur kl klo ore alla las halb viertel'.split(
    ' ',
  ),
);

/** How the languages other than English write weekdays, months, "tomorrow" and "next week"; one language at a time. */
const FOREIGN = { words: new Set<string>(), phrases: new Set<string>() };
const LOCALES = 'de fr es it pt nl sv da nb fi pl cs sk sl hr ro hu tr et lv lt ca id vi'.split(' ');
const NOT_FOREIGN = new Set([...WEEKDAYS, ...MONTHS, 'sun', 'mars', 'mart', 'set', 'mai', 'today', 'now']);
function addLanguage(): void {
  const locale = LOCALES.pop();
  if (locale === undefined) return;
  const add = (name: string) => {
    const plain = name.toLowerCase().trim();
    if (plain.length < 4 || NOT_FOREIGN.has(plain) || /\d/.test(plain)) return;
    (/\s/.test(plain) ? FOREIGN.phrases : FOREIGN.words).add(plain);
  };
  const day = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
  const inDate = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  for (let n = 0; n < 12; n++) {
    const at = new Date(Date.UTC(2026, n, 1 + n));
    if (n < 7) add(day.format(at));
    add(month.format(at));
    add(inDate.formatToParts(at).find(({ type }) => type === 'month')?.value ?? '');
  }
  const near = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const n of [-2, -1, 0, 1, 2]) add(near.format(n, 'day'));
  for (const n of [0, 1]) add(near.format(n, 'week'));
}
const foreignNames = (): { words: ReadonlySet<string>; phrases: readonly string[] } => {
  while (LOCALES.length > 0) addLanguage();
  return { words: FOREIGN.words, phrases: [...FOREIGN.phrases] };
};

/** Read once before anything is waiting: the first reading of a process costs ten times a later one. */
const SAMPLES = [
  'Tuesday 10 March at 2 PM works for us, or Wednesday next week.',
  'The 11th from 2 to 3 PM, 2026-03-11 at 14:00, half past two, 11/3 or 14/3.',
  'Monday to Friday, 9 AM - 5 PM ET. In two days, tomorrow morning at four, not in May.',
];
let warm: Promise<void> | undefined;
/** Gets the reader ready in short steps, with the calls and other work of this process in between. */
export function prepareDates(): Promise<void> {
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  warm ??= (async () => {
    for (; LOCALES.length > 0; await turn()) addLanguage();
    for (const sample of [...SAMPLES, SAMPLES.join(' ').repeat(4)])
      for (const zone of ['UTC', 'America/Chicago']) {
        await turn();
        readDates(sample, Date.UTC(2026, 2, 2, 15), zone);
      }
    await turn();
  })();
  return warm;
}

/** Whether a text is in a language other than English, as far as its letters and small words say. */
export function isForeign(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (letters > 0 && latin < letters / 2) return true;
  const { words, phrases } = foreignNames();
  // "9 AM IST" says nothing about the language, though "am" and "ist" are words of another one.
  const lower = text
    .replace(/\d\s*[ap]\.?m\b/gi, ' ')
    .replace(/\b[A-Z]{2,4}\b/g, ' ')
    .toLowerCase();
  let own = 0;
  let other = phrases.filter((phrase) => lower.includes(phrase)).length * 2;
  for (const word of lower.match(/[\p{L}\p{M}]+/gu) ?? []) {
    if (words.has(word)) other += 2;
    if (ENGLISH.has(word)) own++;
    else if (WEEKDAYS.includes(word)) own += 2;
    else if (OTHERS.has(word)) other++;
  }
  return other > own;
}

/** Anything a date or a time could be written with, in whatever language. */
function hintsAt(text: string): boolean {
  const { words, phrases } = foreignNames();
  const lower = text.toLowerCase();
  return (
    /(?<!\d)\p{Nd}{1,2}(?!\p{Nd})/u.test(text) ||
    phrases.some((phrase) => lower.includes(phrase)) ||
    (lower.match(/[\p{L}\p{M}]+/gu) ?? []).some((word) => words.has(word) || at3Exact(word)) ||
    /[月火水木金土日]曜|星期|周[一二三四五六日]|明天|后天|明日|今日|今天|내일|오늘|요일|завтра|сегодня|понедельник|вторник|сред[ау]|четверг|пятниц|суббот|воскресенье|غد|اليوم|מחר|היום|कल|आज|พรุ่งนี้|αύριο|σήμερα/iu.test(
      text,
    )
  );
}
const at3Exact = (word: string) =>
  WEEKDAYS.includes(word) || (MONTHS.includes(word) && word !== 'may' && word !== 'march');

/** Whether a day, a month or "tomorrow" stands in it as another language writes it, or any figure in a text of one. */
export const foreignDate = (text: string): boolean => hintsAt(isForeign(text) ? text : text.replace(/\p{Nd}/gu, ' '));

/** Reads `text`, written at `writtenAt`, for a reader in `zone`. */
export function readDates(text: string, writtenAt: number, zone: string): Read {
  // Same length, so that every place still means the same.
  const clean = text
    .replace(/[\u00a0\u202f\u2009]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    // "*Wednesday* 11 March"
    .replace(/[*_]/g, ' ')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    // What is quoted below an answer is not what it says.
    .replace(/^-{2,}[ \t]*(?:Original Message|Forwarded message)[\s\S]*/im, (rest) => ' '.repeat(rest.length))
    .replace(/^[ \t]*(?:>.*|On .{5,300} wrote:[ \t]*)$/gm, (line) => ' '.repeat(line.length))
    // Word by word: one pattern for all of it takes minutes over a long row of "a@a@a@".
    .replace(/\S+/g, (word) => {
      const at = word.indexOf('@');
      if (at > 0 && word.indexOf('.', at + 2) > 0) return ' '.repeat(word.length);
      return word.replace(/(?:https?:\/\/|www\.).+/i, (link) => ' '.repeat(link.length));
    });
  const nothing = { mentions: [], odd: [], foreign: false, over: false, words: clean };
  if (overfull(clean)) return { ...nothing, over: true };
  if (isForeign(clean)) return { ...nothing, foreign: hintsAt(clean) };

  const today = localOf(writtenAt, zone).day;
  const days: DayFound[] = [];
  const times: TimeFound[] = [];
  const odd: Odd[] = [];
  let left = withoutOthers(clean.replace(ownNames(zone), (name) => ' '.repeat(name.length)));
  const quote = (said: string) => `"${said.trim().replace(/\s+/g, ' ').slice(0, 60)}"`;
  const doubt = (said: string, why: string, start: number, date = true) =>
    odd.push({ text: `says ${quote(said)}, and ${why}`, start, end: start + said.length, date });
  const mistaken = (said: string, why: string, start: number) =>
    odd.push({
      text: `says ${quote(said)}. That does not fit: ${why}`,
      start,
      end: start + said.length,
      date: true,
      wrong: true,
    });
  /** Goes over all matches; what `use` takes is blanked, so that nothing reads it twice. */
  const each = (pattern: string | RegExp, use: (m: RegExpExecArray) => boolean | 'other' | undefined) => {
    const re = typeof pattern === 'string' ? new RegExp(pattern, 'g') : pattern;
    for (let m = re.exec(left); m !== null; m = re.exec(left)) {
      if (m[0] === '') re.lastIndex++;
      else {
        const taken = use(m);
        if (taken === false) continue;
        const by = taken === 'other' ? OTHER_THING : TAKEN;
        left = left.slice(0, m.index) + blank(m[0].length, by) + left.slice(m.index + m[0].length);
      }
    }
  };
  const addDays = (m: RegExpExecArray, from: Day, to: Day = from, more: Partial<DayFound> = {}) => {
    days.push({ index: m.index, end: m.index + m[0].length, said: m[0], from, to, ...more });
    return true;
  };

  /** Without a year, the one nearest ahead; up to half a year ago it is taken as over. */
  const yearFor = (m: number, d: number): number => {
    const { y } = partsOf(today);
    return [y - 1, y, y + 1].find((year) => dayOf(year, m, d) >= today - 183) ?? y;
  };
  /** A date with the weekday said beside it; nothing when it cannot be one. */
  const dated = (m: RegExpExecArray, wd: string | undefined, d: number, month: number, year?: string) => {
    const y = year === undefined ? yearFor(month, d) : Number(year.length === 2 ? `20${year}` : year);
    const day = dayOf(y, month, d);
    if (partsOf(day).m !== month) {
      mistaken(m[0], 'there is no such day', m.index);
      return true;
    }
    if (wd !== undefined && at3(WEEKDAYS, wd) !== weekdayOf(day)) {
      mistaken(m[0], `that day is a ${title(WEEKDAYS[weekdayOf(day)] ?? '')}`, m.index);
      return true;
    }
    return addDays(m, day);
  };
  const month = (word: string) => at3(MONTHS, word) + 1;

  each(/\b(20\d{2})([-/.])(\d{1,2})\2(\d{1,2})(?=\b|T)/g, (m) => dated(m, undefined, Number(m[4]), Number(m[3]), m[1]));
  const W = `(?:\\b(${WD}),?\\s+)?`;
  const AND = '\\s*(?:,\\s*(?:or|and)?|\\bor\\b|\\band\\b|&|/|-|\\bto\\b|\\bthrough\\b|\\buntil\\b)\\s*';
  // "Tuesday 10 or Wednesday 11 March", "10, 11 and 12 March": the month stands once, at the end.
  each(
    `${W}(?:the\\s+)?\\b(${NTH})(?=(?:${AND}(?:on\\s+)?(?:${WD},?\\s+)?(?:the\\s+)?${NTH}){1,5}${OF}(${MON_DATED})(?![A-Za-z])${YEAR})`,
    (m) => dated(m, m[1], nth(m[2] ?? ''), month(m[3] ?? ''), m[4] ?? m[5]),
  );
  each(`${W}(?:the\\s+)?\\b(${NTH})${OF}(${MON_DATED})(?![A-Za-z])${YEAR}`, (m) =>
    dated(m, m[1], nth(m[2] ?? ''), month(m[3] ?? ''), m[4] ?? m[5]),
  );
  // No time of day: "March 10, 2 PM".
  const NO_HOUR = "(?!\\s*(?::\\d|[ap]\\.?\\s?m\\b|h\\b|o'?\\s?clock|\\d))";
  each(
    `${W}\\b(${MON_DATED})(?:\\s+(?:the\\s+)?|-)(${NTH})${NO_HOUR}((?:\\s*(?:-|to|through|until|or|and|&|/)\\s*(?:the\\s+)?${NTH}${NO_HOUR}(?![A-Za-z])){0,5})${YEAR}(?:\\s*\\((${WD})\\))?`,
    (m) => {
      const the = month(m[2] ?? '');
      const year = m[5] ?? m[6];
      dated(m, m[1] ?? m[7], nth(m[3] ?? ''), the, year);
      let from = nth(m[3] ?? '');
      for (const [, join, other = ''] of (m[4] ?? '').matchAll(
        new RegExp(`(-|to|through|until|or|and|&|/)\\s*(?:the\\s+)?(${NTH})`, 'g'),
      )) {
        const to = nth(other);
        const whole = /^(?:-|to|through|until)$/.test(join ?? '');
        if (whole && to > from && days.length > 0 && partsOf(days.at(-1)?.to ?? 0).d === from) {
          const last = days.at(-1) as DayFound;
          if (partsOf(last.to + to - from).d === to) last.to += to - from;
          else doubt(m[0], 'there is no such day', m.index);
        } else dated(m, undefined, to, the, year);
        from = to;
      }
      return true;
    },
  );
  // Day and month in figures: which is which is known when one of them cannot be a month, or by the weekday beside it.
  each(`${W}(?<![\\d./-])\\b(\\d{1,2})([./-])(\\d{1,2})(?:\\3(\\d{4}|\\d{2}))?\\b(?![\\d/-]|\\.\\d)`, (m) => {
    const [a, b] = [Number(m[2]), Number(m[4])];
    // "1.5" and "2-3" are no dates; "5.1.2026" and "14/1" are.
    if (m[5] === undefined && (m[3] !== '/' || a > 31 || b > 31 || a === 0 || b === 0)) return false;
    if (a > 12 && b <= 12) return dated(m, m[1], a, b, m[5]);
    if (b > 12 && a <= 12) return dated(m, m[1], b, a, m[5]);
    if (a === b && a <= 12) return dated(m, m[1], a, b, m[5]);
    if (a > 12) return false;
    const year = m[5] === undefined ? undefined : Number(m[5].length === 2 ? `20${m[5]}` : m[5]);
    const fits = [
      { d: a, m: b },
      { d: b, m: a },
    ].filter(
      (one) =>
        m[1] !== undefined && weekdayOf(dayOf(year ?? yearFor(one.m, one.d), one.m, one.d)) === at3(WEEKDAYS, m[1]),
    );
    if (fits.length === 1 && fits[0] !== undefined) return dated(m, m[1], fits[0].d, fits[0].m, m[5]);
    doubt(m[0], 'it is not sure which of the two is the month', m.index);
    return true;
  });
  /** The one day with this number ahead of today, no further than a month and a bit. */
  const numbered = (n: number): Day | undefined => {
    for (let day = today; day < today + 62; day++) if (partsOf(day).d === n) return day;
    return undefined;
  };
  each(`\\b(${WD}),?\\s+(?:the\\s+)?(\\d{1,2}(?:st|nd|rd|th)|(?<=the\\s)${ORDINAL})\\b`, (m) => {
    const n = nth(m[2] ?? '');
    const day = [numbered(n), numbered(n) === undefined ? undefined : nextNumbered(numbered(n) as Day, n)].find(
      (one) => one !== undefined && weekdayOf(one) === at3(WEEKDAYS, m[1] ?? ''),
    );
    if (day === undefined) {
      doubt(m[0], 'there is no such day in the weeks ahead', m.index);
      return true;
    }
    return addDays(m, day);
  });
  // "the 11th": of this month or the next, unless it counts something.
  each(
    `(?:(?<=\\b[Tt]he\\s+)(?:\\d{1,2}(?:st|nd|rd|th)|${ORDINAL})|\\b(?:[4-9]|[12]\\d|3[01]|[1-3])(?:st|nd|rd|th))\\b`,
    (m) => {
      const after = left.slice(m.index + m[0].length, m.index + m[0].length + 60);
      const word = !/\d/.test(m[0]);
      if (COUNTED.test(after)) return 'other';
      const day = numbered(nth(m[0]));
      // "the first", "the second": with nothing but these words they count what was said before.
      if (word && nth(m[0]) < 4 && !/\bon\s+the\s+$/i.test(left.slice(Math.max(0, m.index - 12), m.index)))
        return 'other';
      if (
        day === undefined ||
        !new RegExp(`^\\s*(?:$|[\\n.,;:!?)${TAKEN}-]|(?:${GOES_ON}|from|by|between|around|before|after)\\b)`, 'i').test(
          after,
        )
      )
        doubt(m[0], NOT_READ, m.index, false);
      else addDays(m, day);
      return true;
    },
  );

  const monday = today - ((weekdayOf(today) + 6) % 7);
  // "Friday week", "a week on Friday", "a week from Tuesday".
  each(
    `\\b(${WD})\\s+week\\b(?!\\s*(?:end|of|day))|\\b(?:a|one)\\s+week\\s+(?:on|from)\\s+(?:(${WD})|(today|now|tomorrow)\\b)`,
    (m) => {
      const name = m[1] ?? m[2];
      if (name === undefined) return addDays(m, today + 7 + (m[3] === 'tomorrow' ? 1 : 0));
      const ahead = (at3(WEEKDAYS, name) - weekdayOf(today) + 7) % 7;
      if (ahead === 0) doubt(m[0], 'it is not sure how many weeks ahead that is', m.index);
      else addDays(m, today + ahead + 7);
      return true;
    },
  );
  each(`\\b${WD}\\s+(?:after next|fortnight)\\b|\\b(?:in\\s+)?(?:a|one|two)?\\s*fortnights?\\b`, (m) => {
    doubt(m[0], NOT_READ, m.index);
    return true;
  });
  each(new RegExp(`\\b(${NUM})\\s+(day|week)s?\\s+from\\s+(now|today|tomorrow)\\b`, 'gi'), (m) => {
    const n = numberOf(m[1] ?? '') * (/week/i.test(m[2] ?? '') ? 7 : 1);
    return addDays(m, today + n + (/tomorrow/i.test(m[3] ?? '') ? 1 : 0));
  });
  // "Monday or Tuesday next week": both are of that week.
  each(
    `\\b(${WD})(?=\\s*(?:,|or|and|&|/)\\s*(?:on\\s+)?(?:${WD},?\\s*(?:,|or|and|&|/)\\s*(?:on\\s+)?){0,3}${WD},?\\s+(?:of\\s+)?(this|next)\\s+week\\b)`,
    (m) => addDays(m, monday + (/next/i.test(m[2] ?? '') ? 7 : 0) + ((at3(WEEKDAYS, m[1] ?? '') + 6) % 7)),
  );
  // "Wednesday next week", "next week on Wednesday".
  each(`\\b(${WD}),?\\s+(?:of\\s+)?(this|next)\\s+week\\b|\\b([Tt]his|[Nn]ext)\\s+week,?\\s+(?:on\\s+)?(${WD})`, (m) =>
    addDays(m, monday + (/next/i.test(m[2] ?? m[3] ?? '') ? 7 : 0) + ((at3(WEEKDAYS, m[1] ?? m[4] ?? '') + 6) % 7)),
  );
  each(/\b(?:the\s+)?day after tomorrow\b/gi, (m) => addDays(m, today + 2));
  each(/\b(?:today|tonight|later on today|this (?=morning\b|afternoon\b|evening\b))/gi, (m) => {
    if (/tonight/i.test(m[0])) {
      addDays(m, today, today, { near: true });
      times.push({ index: m.index, end: m.index + m[0].length, said: '', clock: { from: 17 * 60, to: 24 * 60 } });
      return true;
    }
    return addDays(m, today, today, { near: true });
  });
  each(/\b(?:tomorrow|tomorow|tommorr?ow|tmrw|tmr)\b/gi, (m) => addDays(m, today + 1));
  each(/\b(?:yesterday|last night)\b/gi, (m) => addDays(m, today - 1, today - 1, { over: true }));
  each(`\\b(${NUM})\\s+(day|week|month|year)s?\\s+ago\\b`, (m) => addDays(m, today - 1, today - 1, { over: true }));
  each(new RegExp(`\\bin\\s+(?:about\\s+)?(${NUM})\\s+(minute|hour|day|week)s?(?:'?\\s+time)?\\b`, 'gi'), (m) => {
    const n = numberOf(m[1] ?? '');
    const unit = (m[2] ?? '').toLowerCase();
    if (unit === 'day') return addDays(m, today + n);
    if (unit === 'week') return addDays(m, monday + 7 * n, monday + 7 * n + 6, { period: true });
    const local = localOf(writtenAt + n * (unit === 'hour' ? 3_600_000 : 60_000), zone);
    addDays(m, local.day);
    times.push({ index: m.index, end: m.index + m[0].length, said: '', clock: { from: local.minutes } });
    return true;
  });
  // Times. The words that say a part of the day settle a figure without am or pm.
  const half = `(?:\\s*([ap])\\.?\\s?m\\b\\.?)`;
  const T = `(\\d{1,2}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=\\s*(?:[ap]\\.?m\\b|o'?\\s?clock)))(?:[:.](\\d{2}))?(?!\\d)(?:\\s*o'?\\s?clock\\b)?${half}?`;
  const PART = `(?:\\s+(?:in the\\s+)?(morning|afternoon|evening)\\b|\\s+at\\s+(night)\\b)?`;
  const minutesOf = (
    h: string,
    min: string | undefined,
    ap: string | undefined,
    part: string | undefined,
  ): Hour | undefined => {
    const hour = numberOf(h);
    const minute = Number(min ?? 0);
    if (minute > 59 || hour > 24) return undefined;
    if (ap !== undefined) {
      if (hour > 12 || hour === 0) return undefined;
      return { at: ((hour % 12) + (ap.toLowerCase() === 'p' ? 12 : 0)) * 60 + minute };
    }
    if (hour > 12 || hour === 0 || /^0/.test(h)) return { at: hour * 60 + minute };
    if (part !== undefined) return { at: ((hour % 12) + (part === 'morning' ? 0 : 12)) * 60 + minute };
    // The half of the day that lies in ordinary hours, 8 to 18; at 7 there is none.
    const [am, pm] = [(hour % 12) * 60 + minute, ((hour % 12) + 12) * 60 + minute];
    if (pm <= ORDINARY[1]) return { at: pm, either: true };
    if (am >= ORDINARY[0]) return { at: am, either: true };
    return { at: hour < 7 ? pm : am, either: true, loose: true };
  };
  const zoneAfter = (end: number): { zone?: string; length: number; unknown?: string } => {
    const rest = left.slice(end, end + 80);
    const m = new RegExp(`^(?:\\s*\\(?(${ZONE_WORDS})\\)?|\\s*,\\s*(${ZONE_FULL}|${ZONE_SHORT}))`).exec(rest);
    if (m) {
      const words = m[1] ?? m[2] ?? '';
      const named = zoneOf(words);
      return named === undefined ? { length: m[0].length, unknown: words } : { zone: named, length: m[0].length };
    }
    const other = OTHER_ZONE.exec(rest);
    return other ? { length: other[0].length, unknown: other[0].trim().replace('(', '') } : { length: 0 };
  };
  const partBefore = (index: number) =>
    /\b(morning|afternoon|evening)\b[^.!?\n]{0,12}$/i
      .exec(left.slice(Math.max(0, index - 30), index))?.[1]
      ?.toLowerCase();
  /** Takes one time from `start` to the end of the match, with the zone behind it. */
  function addTime(
    m: RegExpExecArray,
    start: number,
    from: Hour | undefined,
    to: Hour | undefined,
    isRange: boolean,
  ): false {
    const length = m.index + m[0].length - start;
    const said = clean.slice(start, start + length);
    const { zone: named, length: more, unknown } = zoneAfter(start + length);
    if (unknown !== undefined)
      doubt(clean.slice(start, start + length + more), 'Cardea does not know that time zone', start);
    else if (from === undefined || (isRange && to === undefined))
      doubt(said, 'it is not sure what time of day that is', start);
    else {
      const word = /\b(after|from|starting(?:\s+at)?|since|before|by|until|till|past)\s*$/i
        .exec(left.slice(Math.max(0, start - 24), start))?.[1]
        ?.toLowerCase();
      const begins = word === 'from' || word?.startsWith('starting');
      const bound: Bound | undefined =
        isRange || word === undefined || (begins && to !== undefined)
          ? undefined
          : begins || /after|since|past/.test(word)
            ? 'after'
            : 'before';
      times.push({
        index: start,
        end: start + length + more,
        said: clean.slice(start, start + length + more),
        clock: {
          from: from.at,
          ...(to === undefined ? {} : { to: to.at > from.at ? to.at : to.at + (to.either ? 720 : 1440) }),
          ...(bound === undefined ? {} : { bound }),
          ...(bound !== undefined && begins ? { begins: true } : {}),
          ...(from.either ? { either: true } : {}),
          ...(from.loose || to?.loose ? { loose: true } : {}),
          ...(named === undefined ? {} : { zone: named }),
        },
      });
    }
    left = left.slice(0, start) + blank(length + more) + left.slice(start + length + more);
    return false;
  }
  // "at 14h", "Tuesday, 16h30", "at 1600", "1400 hours": a clock of 24 hours.
  const beside = (index: number) =>
    new RegExp(`${TAKEN}[\\s,]*(?:at\\s+|@\\s*)?$`).test(left.slice(Math.max(0, index - 12), index));
  const led = (index: number) =>
    /(?:\b(?:at|around|about|before|after|by|until|till|from|to|between|since|starting)\s+|@\s*)$/i.test(
      left.slice(Math.max(0, index - 12), index),
    ) || beside(index);
  const goesOn = (end: number) =>
    new RegExp(`^\\s*(?:$|[\\n.,;:!?)${TAKEN}-]|(?:${GOES_ON}|${ZONE_WORDS})\\b)`).test(left.slice(end, end + 80));
  each(/(?<![\d:./-])\b(\d{1,2})\s?h(?:\s?([0-5]\d))?\b(?![:\d])/gi, (m) => {
    const hour = Number(m[1]);
    if (!led(m.index) || hour > 23) return false;
    const before = left.slice(Math.max(0, m.index - 12), m.index);
    // "about 2h", "after 3h": how long it takes, as well as when.
    if (hour < 7 && !/\bat\s+$/i.test(before) && !beside(m.index)) return false;
    return addTime(m, m.index, { at: hour * 60 + Number(m[2] ?? 0) }, undefined, false);
  });
  each(/(?<![\d:./-])\b([01]\d|2[0-3])([0-5]\d)(?:(\s*(?:hours|hrs|h)\b)|\b(?![-:/]|\.\d))/gi, (m) => {
    if (m[3] === undefined && (!led(m.index) || !goesOn(m.index + m[0].length))) return false;
    if (m[3] === undefined && /^(?:19|20)/.test(m[0])) {
      // "by 2030" is a year; "at 2030" may be one.
      if (!/(?:\bat\s+|@\s*)$/i.test(left.slice(Math.max(0, m.index - 6), m.index)) && !beside(m.index)) return false;
      doubt(m[0], 'it is not sure whether that is a time or a year', m.index);
      return true;
    }
    return addTime(m, m.index, { at: Number(m[1]) * 60 + Number(m[2]) }, undefined, false);
  });
  // How long something takes is no time of day.
  each(
    /(?<![\d:/.-])\b\d+(?:[.,]\d+)?(?:\s*(?:-|to|or)\s*\d+(?:[.,]\d+)?)?[\s-]*(?:minutes?|mins?|hours?|hrs?|h(?:\s?\d{2})?|days?|weeks?|months?|years?|percent|%|people|persons|times|items?|pages?)(?![a-z\d])/gi,
    () => true,
  );

  each(
    /\b(?:the\s+)?(this|next|last|coming|following|past)\s+(week(?:end)?|month)\b|\bthe\s+week\s+after\s+next\b/gi,
    (m) => {
      const which = (m[1] ?? 'after').toLowerCase();
      const step =
        which === 'next' || which === 'following' || which === 'coming'
          ? 1
          : which === 'after'
            ? 2
            : which === 'this'
              ? 0
              : -1;
      const over = step < 0 ? { over: true } : {};
      if (m[2]?.toLowerCase() === 'month') {
        const { y, m: now } = partsOf(today);
        return addDays(m, dayOf(y, now + step, 1), dayOf(y, now + step + 1, 1) - 1, { ...over, period: true });
      }
      const start = monday + 7 * step;
      return m[2]?.toLowerCase() === 'weekend'
        ? addDays(m, start + 5, start + 6, { ...over, period: true })
        : addDays(m, start, start + 6, { ...over, period: true });
    },
  );
  each(
    new RegExp(
      `(?:\\b([Ee]very|[Ee]ach|[Ll]ast|[Nn]ext|[Tt]his coming|[Tt]his|[Cc]oming|[Ff]ollowing)\\s+)?\\b(${WD})(s\\b)?(?!-)`,
      'g',
    ),
    (m) => {
      const wanted = at3(WEEKDAYS, m[2] ?? '');
      const how = (m[1] ?? '').toLowerCase();
      if (how === 'every' || how === 'each' || m[3] !== undefined) {
        doubt(m[0], 'Cardea does not check days that come again', m.index, false);
        return addDays(m, today, today, { each: true });
      }
      const ahead = today + ((wanted - weekdayOf(today) + 7) % 7);
      // "Any day next week except Wednesday": the Wednesday of that week.
      const week = days.find(
        (one) =>
          one.period &&
          !one.over &&
          one.to - one.from === 6 &&
          Math.abs(one.index - m.index) < 60 &&
          !/[.!?;\n]/.test(clean.slice(Math.min(one.end, m.index), Math.max(one.index, m.index))),
      );
      if (how === '' && week !== undefined) return addDays(m, week.from + ((wanted + 6) % 7));
      if (how === 'last') return addDays(m, ahead - 7, ahead - 7, { over: true });
      if (ahead === today && how !== 'next') {
        doubt(m[0], 'it is not sure whether that is the same day or a week later', m.index);
        return true;
      }
      if (how === 'next' || how === 'following') {
        // Next week's: only when that is also the first one ahead do all people mean the same day.
        const inNextWeek = monday + 7 + ((wanted + 6) % 7);
        if (ahead === today || ahead === inNextWeek) return addDays(m, inNextWeek);
        doubt(m[0], 'it is not sure whether that is this week or the one after', m.index);
        return true;
      }
      return addDays(m, ahead, ahead, { near: true });
    },
  );
  each(
    `\\b(?:[Ii]n|[Bb]y|[Uu]ntil|[Tt]ill|[Ee]arly|[Mm]id|[Ll]ate|[Dd]uring|[Bb]efore|[Aa]fter|[Ss]ince|[Ee]nd of|[Bb]eginning of|[Ss]tart of|[Ff]or)[\\s-]+(${MON})(?![a-z])${YEAR}`,
    (m) => {
      const n = month(m[1] ?? '');
      const y = m[2] === undefined ? yearFor(n, 28) : Number(m[2]);
      return addDays(m, dayOf(y, n, 1), dayOf(y, n + 1, 1) - 1, {
        period: true,
        ...(/before|by|until|till/i.test(m[0])
          ? { bound: 'before' }
          : /after|since/i.test(m[0])
            ? { bound: 'after' }
            : {}),
      });
    },
  );

  // "half past two" is 2:30 for everybody; "half three" is not.
  each(
    new RegExp(
      `\\b(half|(?:a\\s+)?quarter|ten|twenty|five)\\s+(past|after|to)\\s+(${HOUR_WORD}|\\d{1,2})\\b(?:\\s*([ap])\\.?m\\b)?`,
      'gi',
    ),
    (m) => {
      const word = (m[1] ?? '').toLowerCase();
      const by = word === 'half' ? 30 : word.endsWith('quarter') ? 15 : numberOf(word === 'twenty' ? '20' : word);
      const hour = minutesOf(m[3] ?? '', '00', m[4], undefined);
      if (word === 'half' && /to/i.test(m[2] ?? '')) return addTime(m, m.index, undefined, undefined, false);
      const at = hour && { ...hour, at: hour.at + (/to/i.test(m[2] ?? '') ? -by : by) };
      return addTime(m, m.index, at && at.at >= 0 ? at : undefined, undefined, false);
    },
  );
  // "2-3 PM", "from 10:00 to 11:30", "between 2 and 4 PM": the first takes its half of the day from the second.
  each(
    new RegExp(
      `(\\bbetween\\s+|\\bfrom\\s+)?(?<![\\d:./-])\\b${T}(?:[ \\t]*(-)[ \\t]*|\\s*(to|until|till|and)\\s*)${T}${PART}`,
      'gi',
    ),
    (m) => {
      const [, lead, h1 = '', m1, a1, dash, word, h2 = '', m2, a2, p1, p2] = m;
      const join = dash ?? word;
      const start = m.index + (lead?.length ?? 0);
      const figures = m1 !== undefined || m2 !== undefined || a1 !== undefined || a2 !== undefined || p1 !== undefined;
      if (join?.toLowerCase() === 'and' && !/between/i.test(lead ?? '')) return false;
      // "from 2 to 3", "Tuesday, 4 to 5": hours only where nothing is counted.
      if (!figures && (!(lead !== undefined || beside(start)) || !goesOn(m.index + m[0].length))) return false;
      const part = (p1 ?? p2)?.toLowerCase() ?? partBefore(m.index);
      const to = minutesOf(h2, m2, a2, part);
      let from = minutesOf(h1, m1, a1 ?? a2, part);
      if (a1 === undefined && a2 !== undefined && from !== undefined && to !== undefined && from.at >= to.at)
        from = minutesOf(h1, m1, a2.toLowerCase() === 'p' ? 'a' : 'p', part);
      return addTime(m, start, from, to, true);
    },
  );
  // "at 2 or 3 PM"
  each(/(?<![\d:./-])\b(\d{1,2})(?::(\d{2}))?(?=\s*(?:,|or|and|&)\s*\d{1,2}(?::\d{2})?\s*([ap])\.?m\b)/gi, (m) =>
    addTime(m, m.index, minutesOf(m[1] ?? '', m[2], m[3], undefined), undefined, false),
  );
  each(new RegExp(`(?<![\\d:./-])\\b${T}${PART}`, 'gi'), (m) => {
    const [, h = '', min, ap, p1, p2] = m;
    const part = (p1 ?? p2)?.toLowerCase();
    const end = m.index + m[0].length;
    // A figure alone is a time only where the words around it say so.
    if (min === undefined && ap === undefined && part === undefined && !/clock/i.test(m[0])) {
      const before = left.slice(Math.max(0, m.index - 24), m.index);
      if (!led(m.index) && !/\b(?:does|would|is|how about|what about|say)\s+$/i.test(before)) return false;
      if (/\bto\s+$/i.test(before) || !goesOn(end)) return false;
    }
    // "1.5" is no time; "2.30 pm" and "at 9.30" are.
    if (
      min !== undefined &&
      /\d\.\d/.test(m[0]) &&
      ap === undefined &&
      part === undefined &&
      !(led(m.index) && goesOn(end))
    )
      return false;
    return addTime(m, m.index, minutesOf(h, min, ap, part ?? partBefore(m.index)), undefined, false);
  });
  // "at four", "around two"
  each(new RegExp(`\\b${HOUR_WORD}\\b(?:-?ish\\b)?|(?<![\\d:./-])\\b\\d{1,2}-?ish\\b`, 'gi'), (m) => {
    const end = m.index + m[0].length;
    if (
      !/ish$/i.test(m[0]) &&
      (!led(m.index) || !goesOn(end) || /\bto\s+$/i.test(left.slice(Math.max(0, m.index - 6), m.index)))
    )
      return false;
    return addTime(
      m,
      m.index,
      minutesOf(m[0].replace(/-?ish$/i, ''), undefined, undefined, partBefore(m.index)),
      undefined,
      false,
    );
  });
  each(/\b(noon|midday|midnight)\b/gi, (m) =>
    addTime(m, m.index, { at: /midnight/i.test(m[0]) ? 0 : 720 }, undefined, false),
  );
  each(
    /\b(?:(?:early|late|mid)[\s-]+)?(morning|afternoon|evening)s?\b|\b(?:(before|after)\s+)?lunch(?:\s?time)?\b/gi,
    (m) => {
      const near = days.some(
        (d) => !d.each && (Math.abs(m.index - d.end) <= 8 || Math.abs(d.index - (m.index + m[0].length)) <= 8),
      );
      const [from, to] = NAMED_PARTS[(m[1] ?? `${m[2] ?? ''}lunch`).toLowerCase()] ?? [0, 1440];
      // Without a day beside it ("morning or afternoon?") there is nothing it could be wrong about.
      if (near) times.push({ index: m.index, end: m.index + m[0].length, said: m[0], clock: { from, to } });
      return true;
    },
  );

  // "All times are Eastern Time", "in Central Time: Tuesday at 2 PM": said once, for every time without one of its own.
  const bare = times.filter(({ clock }) => clock.zone === undefined);
  if (bare.length > 0) {
    const said = [
      ...left.matchAll(
        new RegExp(`\\b${ZONE_FULL}|\\b(?:in|[Tt]imes?(?:\\s+(?:are|is))?(?:\\s+in)?)\\s+(${ZONE_SHORT})`, 'g'),
      ),
    ].map((m) => ({ words: m[0], zone: zoneOf(m[1] ?? m[0]) }));
    const [one, ...more] = said;
    const other = said.length > 0 ? undefined : left.match(ANY_ZONE)?.[0];
    if (
      other !== undefined ||
      (one !== undefined && (one.zone === undefined || more.some((it) => it.zone !== one.zone)))
    )
      doubt(other ?? one?.words ?? '', 'it is not sure which time zone the times are in', bare[0]?.index ?? 0);
    else if (one?.zone !== undefined) for (const time of bare) time.clock = { ...time.clock, zone: one.zone };
  }

  // What is left over and still can be one.
  const seen = new Set<number>();
  for (const pattern of [
    /\bhalf[\s-](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\b/gi,
    /\b\d{1,2}[:h]\d{2}(?!\d)/gi,
    /\b\d{1,2}\s*(?:uhr|hrs?|h|o'?\s?clock)\b/gi,
    /(?<![\d/])\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b(?!\/)/g,
    /\b\d{1,2}([.-])\d{1,2}\1(?:\d{4}|\d{2})\b/g,
    /(?<![\d.])\b\d{1,2}\.\d{1,2}\.(?!\d)/g,
    /\ba\s+(?:day|week|month)\s+(?:later|earlier)\b/gi,
    /\b\d{1,2}\s*[ap]\.?m\b/gi,
    /\bmay\s+\d{1,2}(?:st|nd|rd|th)?\b/g,
    /\b(?:on|this|next)\s+(?:sat|sun)\b|\b(?:sat|sun)\b(?=,?\s*(?:at\s+)?\d)/g,
    /\b(?:at|on|over|during)\s+(?:the\s+)?weekend\b/gi,
    new RegExp(`\\b${MON}(?![A-Za-z])`, 'g'),
  ])
    for (const m of left.matchAll(pattern)) {
      if (seen.has(m.index)) continue;
      seen.add(m.index);
      doubt(clean.slice(m.index, m.index + m[0].length), NOT_READ, m.index, false);
    }

  return {
    mentions: together(clean, days, times),
    odd: odd.filter((one, n) => odd.findIndex(({ text: other }) => other === one.text) === n),
    foreign: false,
    over: false,
    words: clean,
  };
}

const NOT_READ = 'Cardea cannot read that as a date or a time, so it was not checked';
/** The hours people meet in, in minutes of the day. */
const ORDINARY = [8 * 60, 18 * 60] as const;
interface Hour {
  readonly at: number;
  readonly either?: true;
  readonly loose?: true;
}

const nextNumbered = (day: Day, n: number): Day | undefined => {
  for (let one = day + 1; one < day + 63; one++) if (partsOf(one).d === n) return one;
  return undefined;
};
const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** Puts days and times together: "Tuesday or Wednesday at 2 PM" is two mentions, "Tuesday at 2 or 4 PM" as well. */
function together(text: string, days: DayFound[], times: TimeFound[]): Mention[] {
  days.sort((a, b) => a.index - b.index);
  times.sort((a, b) => a.index - b.index);
  const LINK = /^[\s,]*(?:or|and|&|\/)?[\s,]*(?:on\s+)?(?:the\s+)?$/i;
  // "Monday to Wednesday", "between Monday and Wednesday", "the week of 5 January".
  const joined: DayFound[] = [];
  for (const day of days) {
    const last = joined.at(-1);
    const gap = last === undefined ? '' : text.slice(last.end, day.index);
    const between =
      last !== undefined && /\bbetween\s+(?:the\s+)?$/i.test(text.slice(Math.max(0, last.index - 16), last.index));
    if (
      last &&
      (/^\s*(?:-|to|through|until|till)\s*(?:the\s+)?$/i.test(gap) || (between && /^\s*and\s*$/i.test(gap))) &&
      (day.to >= last.from || last.each)
    ) {
      // "from Monday to Wednesday" begins and ends.
      const { bound: _open, ...rest } = last;
      joined[joined.length - 1] = {
        ...rest,
        end: day.end,
        to: Math.max(last.to, day.to),
        said: text.slice(last.index, day.end),
      };
      continue;
    }
    const before = text.slice(Math.max(0, day.index - 32), day.index);
    if (/\bweek\s+(?:of|commencing|beginning|starting)\s+(?:the\s+)?$/i.test(before))
      joined.push({ ...day, to: day.from + 6, period: true });
    else {
      const word =
        day.bound === undefined
          ? /\b(by|before|until|till|no later than|after|since|from|as of)\s+(?:the\s+)?$/i
              .exec(before)?.[1]
              ?.toLowerCase()
          : undefined;
      joined.push(
        word === undefined ? day : { ...day, bound: /after|since|from|as of/.test(word) ? 'after' : 'before' },
      );
    }
  }
  const ends = [...text.matchAll(/[.!?](?=\s+[A-Z0-9])|\n/g)].map((m) => m.index);
  const sentence = (index: number) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((ends[middle] ?? 0) < index) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const groups: DayFound[][] = [];
  for (const day of joined) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (group && last && LINK.test(text.slice(last.end, day.index))) group.push(day);
    else groups.push([day]);
  }
  const timesOf = new Map<DayFound[], TimeFound[]>();
  const alone: TimeFound[] = [];
  for (const time of times) {
    const inside = groups.find((group) => group.some((day) => day.index <= time.index && time.end <= day.end));
    const after = groups.find((group) => (group[0]?.index ?? 0) >= time.end);
    const before = groups.filter((group) => (group.at(-1)?.end ?? 0) <= time.index).at(-1);
    const here = sentence(time.index);
    const toNext = after === undefined ? '' : text.slice(time.end, after[0]?.index);
    const nextTo = after && /^[\s,]*(?:on\s+)?(?:the\s+)?$/i.test(toNext) ? after : undefined;
    // "Thursday 9 AM or 11 AM, Friday 10 AM", and a list below its day with one time on each line.
    const own = before && timesOf.get(before)?.at(-1);
    const more =
      (own !== undefined &&
        /^\s*(?:,|or|and|&|\/)+\s*(?:at\s+)?$/i.test(text.slice(own.end, time.index)) &&
        (nextTo === undefined || /[,\n]/.test(toNext) || /[ap]m\.\s*$/i.test(text.slice(time.index, time.end)))) ||
      (nextTo === undefined &&
        /\n[ \t]*[-\u2022\u00b7+]?[ \t]*$/.test(text.slice(Math.max(0, time.index - 12), time.index)))
        ? before
        : undefined;
    const same = [before, after].find((group) => group && sentence(group[0]?.index ?? 0) === here);
    // A new line or sentence that only says the time still belongs to the one day above it.
    const only = groups.length === 1 && groups[0]?.length === 1 ? groups[0] : undefined;
    // "Tuesday at 2 PM. Wednesday at 4 PM": the time right behind a day is that day's, whatever stands after it.
    const behind =
      before &&
      !timesOf.has(before) &&
      /^[ \t]*,?[ \t]*(?:(?:at|@|from|around|about)[ \t]*)?$/i.test(text.slice(before.at(-1)?.end, time.index))
        ? before
        : undefined;
    const group = inside ?? behind ?? more ?? nextTo ?? same ?? only;
    if (group) timesOf.set(group, [...(timesOf.get(group) ?? []), time]);
    else alone.push(time);
  }
  /** Whether something else is said between the two: "not 2 PM on Tuesday, but 4 PM". */
  const apart = (from: number, to: number) =>
    /\bbut\b|\bhowever\b|[.!?;\n]|,\s*(?!at\b)[a-z]+\s/i.test(text.slice(from, to));
  const mentions: Mention[] = [];
  for (const group of groups) {
    const first = group[0]?.index ?? 0;
    const last = group.at(-1)?.end ?? 0;
    for (const day of group) {
      if (day.each) continue;
      const base = {
        index: day.index,
        from: day.from,
        to: day.to,
        ...(day.bound === undefined ? {} : { bound: day.bound }),
        ...(day.over ? { over: true } : {}),
        ...(day.period ? { period: true } : {}),
        ...(day.near ? { near: true } : {}),
      };
      const said = day.said.trim();
      const its = timesOf.get(group) ?? [];
      if (its.length === 0) mentions.push({ ...base, said, start: first, end: last });
      for (const time of its) {
        const { bound: _bound, ...free } = base;
        const alone = time.end <= first ? apart(time.end, first) : time.index >= last && apart(last, time.index);
        mentions.push({
          ...free,
          said: [said, time.said.trim()].filter(Boolean).join(' '),
          start: alone ? time.index : Math.min(first, time.index),
          end: alone ? time.end : Math.max(last, time.end),
          time: time.clock,
        });
      }
    }
  }
  for (const time of alone)
    mentions.push({ said: time.said.trim(), index: time.index, start: time.index, end: time.end, time: time.clock });
  return mentions.sort((a, b) => a.index - b.index);
}
