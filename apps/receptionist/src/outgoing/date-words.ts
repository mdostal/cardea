// Reads dates and times in a text (s46-dates, PANT-4343). In code, and in English only: that is the language of
// Cardea's own words. What looks like a date or a time and is not surely understood comes back as `odd`, never as a guess;
// a text in another language is said to be one. Every date is taken as meant at the moment the line was written.
import { zonedInstant } from '../policy/slots.js';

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
export const instantOf = (day: Day, minutes: number, zone: string): number => {
  const { y, m, d } = partsOf(day);
  return zonedInstant(y, m, d, minutes, zone);
};

export type Bound = 'before' | 'after';

export interface Clock {
  /** Minutes of the day, as said. */
  readonly from: number;
  readonly to?: number;
  readonly bound?: Bound;
  /** The zone it names itself. */
  readonly zone?: string;
}

/** One date or time of a text. */
export interface Mention {
  /** The words, as they stand there. */
  readonly said: string;
  readonly index: number;
  /** The days it may mean, both counted in; absent for a time without a day. */
  readonly from?: Day;
  readonly to?: Day;
  readonly bound?: Bound;
  readonly time?: Clock;
  /** Said as over ("yesterday", "last Tuesday"). */
  readonly over?: boolean;
  /** "cannot do Tuesday". */
  readonly not?: boolean;
}

export interface Read {
  readonly mentions: readonly Mention[];
  /** What looks like a date or time and is not surely understood, a clause each: it goes after "the text". */
  readonly odd: readonly string[];
  /** Written in another language, with something in it that may be a date or a time. */
  readonly foreign: boolean;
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

// "Sun", "Sat", "Wed" and "May" are words of their own: short names and May count only with a capital.
const WD =
  '(?:[Mm]onday|[Tt]uesday|[Ww]ednesday|[Tt]hursday|[Ff]riday|[Ss]aturday|[Ss]unday|MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY|(?:Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)(?![a-z])\\.?)';
const MON =
  '(?:[Jj]anuary|[Ff]ebruary|March|[Aa]pril|May|[Jj]une|[Jj]uly|August|august|[Ss]eptember|[Oo]ctober|[Nn]ovember|[Dd]ecember|JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)(?![a-z])\\.?)';
const NTH = '(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?';
const YEAR = '(?:,?\\s+(20\\d{2}))?(?!\\d)';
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
const ZONE_WORDS = `(?:${ZONE_FULL}|${ZONE_SHORT}|(?:Eastern|Central|Mountain|Pacific)\\b(?!\\s+(?:Europe|Africa|Asia|Australia|Indonesia|Greenland|Standard|Daylight|Summer|Western)))`;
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

/** How the languages other than English write weekdays, months, "tomorrow" and "next week". */
const foreignNames: () => { words: ReadonlySet<string>; phrases: readonly string[] } = (() => {
  let made: { words: ReadonlySet<string>; phrases: readonly string[] } | undefined;
  return () => {
    if (made) return made;
    const words = new Set<string>();
    const phrases = new Set<string>();
    const english = new Set([...WEEKDAYS, ...MONTHS, 'sun', 'mars', 'mart', 'set', 'mai', 'today', 'now']);
    const add = (name: string) => {
      const plain = name.toLowerCase().trim();
      if (plain.length < 4 || english.has(plain) || /\d/.test(plain)) return;
      if (/\s/.test(plain)) phrases.add(plain);
      else words.add(plain);
    };
    for (const locale of 'de fr es it pt nl sv da nb fi pl cs sk sl hr ro hu tr et lv lt ca id vi'.split(' ')) {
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
    made = { words, phrases: [...phrases] };
    return made;
  };
})();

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

/** A sentence that says a day or a time does not suit. */
const NOT =
  /\b(?:can'?t|cannot|can not|won'?t|not|isn'?t|doesn'?t|don'?t|unable|unavailable|busy|away|except|other than|out of (?:the )?office|booked up|fully booked|on holiday|no longer)\b/i;

/** Reads `text`, written at `writtenAt`, for a reader in `zone`. */
export function readDates(text: string, writtenAt: number, zone: string): Read {
  // Same length, so that every place still means the same.
  const clean = text
    .replace(/[\u00a0\u202f\u2009]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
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
  if (isForeign(clean)) return { mentions: [], odd: [], foreign: hintsAt(clean) };

  const today = localOf(writtenAt, zone).day;
  const days: DayFound[] = [];
  const times: TimeFound[] = [];
  const odd: string[] = [];
  let left = clean.replace(ownNames(zone), (name) => ' '.repeat(name.length));
  const quote = (said: string) => `"${said.trim().replace(/\s+/g, ' ').slice(0, 60)}"`;
  const doubt = (said: string, why: string) => odd.push(`says ${quote(said)}, and ${why}`);
  /** Goes over all matches; what `use` takes is blanked, so that nothing reads it twice. */
  const each = (pattern: string | RegExp, use: (m: RegExpExecArray) => boolean | undefined) => {
    const re = typeof pattern === 'string' ? new RegExp(pattern, 'g') : pattern;
    for (let m = re.exec(left); m !== null; m = re.exec(left)) {
      if (m[0] === '') re.lastIndex++;
      else if (use(m) !== false) left = left.slice(0, m.index) + blank(m[0].length) + left.slice(m.index + m[0].length);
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
  const dated = (
    m: RegExpExecArray,
    wd: string | undefined,
    d: number,
    month: number,
    year?: string,
    last?: number,
  ) => {
    const y = year === undefined ? yearFor(month, d) : Number(year.length === 2 ? `20${year}` : year);
    const day = dayOf(y, month, d);
    const end = last === undefined ? day : dayOf(y, month, last);
    if (partsOf(day).m !== month || partsOf(end).m !== month || end < day) {
      doubt(m[0], 'there is no such day');
      return true;
    }
    if (wd !== undefined && at3(WEEKDAYS, wd) !== weekdayOf(day)) {
      doubt(m[0], `that day is a ${title(WEEKDAYS[weekdayOf(day)] ?? '')}`);
      return true;
    }
    return addDays(m, day, end);
  };
  const month = (word: string) => at3(MONTHS, word) + 1;
  const nth = (word: string) => Number.parseInt(word, 10);

  each(/\b(20\d{2})-(\d{2})-(\d{2})(?=\b|T)/g, (m) => dated(m, undefined, Number(m[3]), Number(m[2]), m[1]));
  const W = `(?:\\b(${WD}),?\\s+)?`;
  each(
    `${W}(?:the\\s+)?\\b(${NTH})(?:\\s*(?:-|to|through|until)\\s*(${NTH}))?\\s+(?:of\\s+)?(${MON})(?![a-z])${YEAR}`,
    (m) => dated(m, m[1], nth(m[2] ?? ''), month(m[4] ?? ''), m[5], m[3] === undefined ? undefined : nth(m[3])),
  );
  each(
    `${W}\\b(${MON})\\s+(?:the\\s+)?(${NTH})(?!\\s*(?::\\d|[ap]\\.?m\\b|\\d))(?:\\s*(?:-|to|through|until)\\s*(${NTH})(?!\\s*(?::\\d|[ap]\\.?m\\b|\\d)))?${YEAR}(?:\\s*\\((${WD})\\))?`,
    (m) => dated(m, m[1] ?? m[6], nth(m[3] ?? ''), month(m[2] ?? ''), m[5], m[4] === undefined ? undefined : nth(m[4])),
  );
  // Day and month in figures: which is which is known only when one of them cannot be a month.
  each(`${W}(?<![\\d./-])\\b(\\d{1,2})([./-])(\\d{1,2})(?:\\3(\\d{4}|\\d{2}))?\\b(?![\\d/-]|\\.\\d)`, (m) => {
    const [a, b] = [Number(m[2]), Number(m[4])];
    // "24/7", "1.5" and "2-3" are no dates; "5.1.2026" and "14/1" are.
    if (m[5] === undefined && (m[3] !== '/' || a > 31 || b > 31 || (a === 24 && b === 7) || a === 0 || b === 0))
      return false;
    if (a > 12 && b <= 12) return dated(m, m[1], a, b, m[5]);
    if (b > 12 && a <= 12) return dated(m, m[1], b, a, m[5]);
    if (a === b && a <= 12) return dated(m, m[1], a, b, m[5]);
    doubt(m[0], 'it is not sure which of the two is the month');
    return true;
  });
  /** The one day with this number ahead of today, no further than a month and a bit. */
  const numbered = (n: number): Day | undefined => {
    for (let day = today; day < today + 62; day++) if (partsOf(day).d === n) return day;
    return undefined;
  };
  each(`\\b(${WD}),?\\s+(?:the\\s+)?(\\d{1,2}(?:st|nd|rd|th))\\b`, (m) => {
    const n = nth(m[2] ?? '');
    const day = [numbered(n), numbered(n) === undefined ? undefined : nextNumbered(numbered(n) as Day, n)].find(
      (one) => one !== undefined && weekdayOf(one) === at3(WEEKDAYS, m[1] ?? ''),
    );
    if (day === undefined) {
      doubt(m[0], 'there is no such day in the weeks ahead');
      return true;
    }
    return addDays(m, day);
  });
  each(
    /\b(?:on|by|until|till|before|after|from|for)\s+(the\s+(\d{1,2})(?:st|nd|rd|th))\b(?!\s+(?!at|or|and|to|in|is|was|works?|would|if|then|with|but|of (?:this|next) month)[a-z])/gi,
    (m) => {
      const day = numbered(nth(m[2] ?? ''));
      if (day === undefined) return false;
      const at = m.index + m[0].length - (m[1] ?? '').length;
      days.push({ index: at, end: m.index + m[0].length, said: m[1] ?? '', from: day, to: day });
      return true;
    },
  );

  const monday = today - ((weekdayOf(today) + 6) % 7);
  each(/\b(?:the\s+)?day after tomorrow\b/gi, (m) => addDays(m, today + 2));
  each(/\b(?:today|tonight|later on today|this (?=morning\b|afternoon\b|evening\b))/gi, (m) => {
    if (/tonight/i.test(m[0])) {
      addDays(m, today);
      times.push({ index: m.index, end: m.index + m[0].length, said: '', clock: { from: 17 * 60, to: 24 * 60 } });
      return true;
    }
    return addDays(m, today);
  });
  each(/\btomorrow\b/gi, (m) => addDays(m, today + 1));
  each(/\b(?:yesterday|last night)\b/gi, (m) => addDays(m, today - 1, today - 1, { over: true }));
  each(`\\b(${NUM})\\s+(day|week|month|year)s?\\s+ago\\b`, (m) => addDays(m, today - 1, today - 1, { over: true }));
  each(new RegExp(`\\bin\\s+(?:about\\s+)?(${NUM})\\s+(minute|hour|day|week)s?(?:'?\\s+time)?\\b`, 'gi'), (m) => {
    const n = numberOf(m[1] ?? '');
    const unit = (m[2] ?? '').toLowerCase();
    if (unit === 'day') return addDays(m, today + n);
    if (unit === 'week') return addDays(m, monday + 7 * n, monday + 7 * n + 6);
    const local = localOf(writtenAt + n * (unit === 'hour' ? 3_600_000 : 60_000), zone);
    addDays(m, local.day);
    times.push({ index: m.index, end: m.index + m[0].length, said: '', clock: { from: local.minutes } });
    return true;
  });
  // How long something takes is no time of day.
  each(
    /(?<![\d:/.-])\b\d+(?:[.,]\d+)?(?:\s*(?:-|to|or)\s*\d+(?:[.,]\d+)?)?[\s-]*(?:minutes?|mins?|hours?|hrs?|h|days?|weeks?|months?|years?|percent|%|people|persons|times|euros?|dollars?|items?|pages?)(?![a-z\d])/gi,
    () => true,
  );
  each(/[$€£]\s?\d[\d.,]*|\b24\/7\b/g, () => true);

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
        return addDays(m, dayOf(y, now + step, 1), dayOf(y, now + step + 1, 1) - 1, over);
      }
      const start = monday + 7 * step;
      return m[2]?.toLowerCase() === 'weekend'
        ? addDays(m, start + 5, start + 6, over)
        : addDays(m, start, start + 6, over);
    },
  );
  each(
    new RegExp(`(?:\\b(every|each|last|next|this|coming|this coming|following)\\s+)?\\b(${WD})(s\\b)?(?!-)`, 'g'),
    (m) => {
      const wanted = at3(WEEKDAYS, m[2] ?? '');
      const how = (m[1] ?? '').toLowerCase();
      if (how === 'every' || how === 'each' || m[3] !== undefined) return addDays(m, today, today, { each: true });
      const ahead = today + ((wanted - weekdayOf(today) + 7) % 7);
      if (how === 'last') return addDays(m, ahead - 7, ahead - 7, { over: true });
      if (ahead === today && how !== 'next') {
        doubt(m[0], 'it is not sure whether that is the same day or a week later');
        return true;
      }
      if (how === 'next' || how === 'following') {
        // Next week's: only when that is also the first one ahead do all people mean the same day.
        const inNextWeek = monday + 7 + ((wanted + 6) % 7);
        if (ahead === today || ahead === inNextWeek) return addDays(m, inNextWeek);
        doubt(m[0], 'it is not sure whether that is this week or the one after');
        return true;
      }
      return addDays(m, ahead);
    },
  );
  each(
    `\\b(?:in|by|until|till|early|mid|mid-|late|during|before|after|since|end of|beginning of|start of|for)[\\s-]+(${MON})(?![a-z])${YEAR}`,
    (m) => {
      const n = month(m[1] ?? '');
      const y = m[2] === undefined ? yearFor(n, 28) : Number(m[2]);
      return addDays(
        m,
        dayOf(y, n, 1),
        dayOf(y, n + 1, 1) - 1,
        /before|by|until|till/.test(m[0]) ? { bound: 'before' } : /after|since/.test(m[0]) ? { bound: 'after' } : {},
      );
    },
  );

  // Times. The words that say a part of the day settle a figure without am or pm.
  const half = `(?:\\s*([ap])\\.?\\s?m\\b\\.?)`;
  const T = `(\\d{1,2}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=\\s*(?:[ap]\\.?m\\b|o'?\\s?clock)))(?:[:.](\\d{2}))?(?!\\d)(?:\\s*o'?\\s?clock\\b)?${half}?`;
  const PART = `(?:\\s+(?:in the\\s+)?(morning|afternoon|evening)\\b|\\s+at\\s+(night)\\b)?`;
  const minutesOf = (
    h: string,
    min: string | undefined,
    ap: string | undefined,
    part: string | undefined,
  ): number | undefined => {
    const hour = numberOf(h);
    const minute = Number(min ?? 0);
    if (minute > 59 || hour > 24) return undefined;
    if (ap !== undefined) {
      if (hour > 12 || hour === 0) return undefined;
      return ((hour % 12) + (ap.toLowerCase() === 'p' ? 12 : 0)) * 60 + minute;
    }
    if (hour > 12 || hour === 0 || /^0/.test(h)) return hour * 60 + minute;
    if (part !== undefined) return ((hour % 12) + (part === 'morning' ? 0 : 12)) * 60 + minute;
    // Read the same by everybody: written like a clock of 24 hours, or in the hours people work.
    if (min !== undefined ? hour >= 7 : hour >= 9) return hour * 60 + minute;
    return undefined;
  };
  const zoneAfter = (end: number): { zone?: string; length: number; unknown?: string } => {
    const rest = left.slice(end);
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
    /\b(morning|afternoon|evening)\b[^.!?\n]{0,12}$/i.exec(left.slice(0, index))?.[1]?.toLowerCase();
  const addTime = (
    m: RegExpExecArray,
    start: number,
    from: number | undefined,
    to: number | undefined,
    isRange: boolean,
  ) => {
    const length = m.index + m[0].length - start;
    const said = clean.slice(start, start + length);
    const { zone: named, length: more, unknown } = zoneAfter(start + length);
    if (unknown !== undefined) doubt(clean.slice(start, start + length + more), 'Cardea does not know that time zone');
    else if (from === undefined || (isRange && to === undefined))
      doubt(said, 'it is not sure what time of day that is');
    else {
      const word = /\b(after|from|since|before|by|until|till|past)\s*$/i.exec(left.slice(0, start))?.[1]?.toLowerCase();
      const bound: Bound | undefined =
        isRange || word === undefined || (word === 'from' && to !== undefined)
          ? undefined
          : /after|from|since|past/.test(word)
            ? 'after'
            : 'before';
      times.push({
        index: start,
        end: start + length + more,
        said: clean.slice(start, start + length + more),
        clock: {
          from,
          ...(to === undefined ? {} : { to: to <= from ? to + 1440 : to }),
          ...(bound === undefined ? {} : { bound }),
          ...(named === undefined ? {} : { zone: named }),
        },
      });
    }
    left = left.slice(0, start) + blank(length + more) + left.slice(start + length + more);
    return false;
  };
  each(
    /\b(?:half|(?:a\s+)?quarter|ten|twenty|five)\s+(?:past|to|after)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\b(?:\s*[ap]\.?m\b)?/gi,
    (m) => {
      doubt(m[0], 'it is not sure what time of day that is');
      return true;
    },
  );
  // "2-3 PM", "from 10:00 to 11:30", "between 2 and 4 PM": the first takes its half of the day from the second.
  each(new RegExp(`(\\bbetween\\s+)?(?<![\\d:./-])\\b${T}\\s*(-|to|until|till|and)\\s*${T}${PART}`, 'gi'), (m) => {
    const [, between, h1 = '', m1, a1, join, h2 = '', m2, a2, p1, p2] = m;
    const figures = m1 !== undefined || m2 !== undefined || a1 !== undefined || a2 !== undefined || p1 !== undefined;
    if (!figures || (join?.toLowerCase() === 'and' && between === undefined)) return false;
    const part = (p1 ?? p2)?.toLowerCase() ?? partBefore(m.index);
    const to = minutesOf(h2, m2, a2, part);
    let from = minutesOf(h1, m1, a1 ?? a2, part);
    if (a1 === undefined && a2 !== undefined && from !== undefined && to !== undefined && from >= to)
      from = minutesOf(h1, m1, a2.toLowerCase() === 'p' ? 'a' : 'p', part);
    if (a1 === undefined && a2 === undefined && from === undefined && to !== undefined && to > 12 * 60)
      from = undefined;
    return addTime(m, m.index + (between?.length ?? 0), from, to, true);
  });
  // "at 2 or 3 PM"
  each(/(?<![\d:./-])\b(\d{1,2})(?::(\d{2}))?(?=\s*(?:,|or|and|&)\s*\d{1,2}(?::\d{2})?\s*([ap])\.?m\b)/gi, (m) =>
    addTime(m, m.index, minutesOf(m[1] ?? '', m[2], m[3], undefined), undefined, false),
  );
  each(new RegExp(`(?<![\\d:./-])\\b${T}${PART}`, 'gi'), (m) => {
    const [, h = '', min, ap, p1, p2] = m;
    const part = (p1 ?? p2)?.toLowerCase();
    if (/[a-z]/i.test(h) && ap === undefined && !/clock/i.test(m[0])) return false;
    // A figure alone is a time only where the words around it say so.
    if (min === undefined && ap === undefined && part === undefined && !/clock/i.test(m[0])) {
      const before = left.slice(0, m.index);
      const after = left.slice(m.index + m[0].length);
      if (!/\b(?:at|around|about|before|after|by|until|till|from)\s+$/i.test(before)) return false;
      if (
        !new RegExp(
          `^\\s*(?:$|[\\n.,;!?)${TAKEN}-]|(?:on|or|and|to|if|works?|would|is|sharp|instead|then|${ZONE_WORDS})\\b)`,
        ).test(after)
      )
        return false;
    }
    // "1.5" is no time; "2.30 pm" is.
    if (min !== undefined && /\d\.\d/.test(m[0]) && ap === undefined && part === undefined) return false;
    return addTime(m, m.index, minutesOf(h, min, ap, part ?? partBefore(m.index)), undefined, false);
  });
  each(/\b(noon|midday|midnight)\b/gi, (m) => addTime(m, m.index, /midnight/i.test(m[0]) ? 0 : 720, undefined, false));
  each(/\b(?:(early|late|mid)[\s-]+)?(morning|afternoon|evening)s?\b/gi, (m) => {
    const near = days.some(
      (d) => !d.each && (Math.abs(m.index - d.end) <= 8 || Math.abs(d.index - (m.index + m[0].length)) <= 8),
    );
    const [from, to] = NAMED_PARTS[(m[2] ?? '').toLowerCase()] ?? [0, 1440];
    if (near && !/\bgood\s$/i.test(left.slice(0, m.index)))
      times.push({ index: m.index, end: m.index + m[0].length, said: m[0], clock: { from, to } });
    return true;
  });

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
      doubt(other ?? one?.words ?? '', 'it is not sure which time zone the times are in');
    else if (one?.zone !== undefined) for (const time of bare) time.clock = { ...time.clock, zone: one.zone };
  }

  // What is left over and still looks like one.
  for (const pattern of [
    /\b\d{1,2}[:h]\d{2}(?!\d)/gi,
    /\b\d{1,2}\s*(?:uhr|hrs?|h)\b/gi,
    /(?<![\d/])\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b(?!\/)/g,
    /\b\d{1,2}([.-])\d{1,2}\1(?:\d{4}|\d{2})\b/g,
    /\b\d{1,2}\s*[ap]\.?m\b/gi,
    /\b(?:on|by|until|before|after)\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)\b/gi,
    /\bmay\s+\d{1,2}(?:st|nd|rd|th)?\b/g,
    new RegExp(`\\b(?!March\\b|May\\b|Mar\\b)${MON}(?![a-z])`, 'g'),
  ])
    for (const m of left.matchAll(pattern))
      doubt(m[0].split(TAKEN).join(' '), 'Cardea does not understand that as a date or a time');

  return { mentions: together(clean, days, times), odd: [...new Set(odd)], foreign: false };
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
    const between = last !== undefined && /\bbetween\s+$/i.test(text.slice(0, last.index));
    if (
      last &&
      (/^\s*(?:-|to|through|until|till)\s*(?:the\s+)?$/i.test(gap) || (between && /^\s*and\s*$/i.test(gap))) &&
      (day.to >= last.from || last.each)
    ) {
      joined[joined.length - 1] = {
        ...last,
        end: day.end,
        to: Math.max(last.to, day.to),
        said: text.slice(last.index, day.end),
      };
      continue;
    }
    const before = text.slice(0, day.index);
    if (/\bweek\s+(?:of|commencing|beginning|starting)\s+(?:the\s+)?$/i.test(before))
      joined.push({ ...day, to: day.from + 6 });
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
  const sentence = (index: number) => {
    const ends = /[.!?](?=\s+[A-Z0-9])|\n\s*\n|\n/g;
    let n = 0;
    for (const m of text.matchAll(ends)) if (m.index < index) n++;
    return n;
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
    const nextTo =
      after && /^[\s,]*(?:on\s+)?(?:the\s+)?$/i.test(text.slice(time.end, after[0]?.index)) ? after : undefined;
    const same = [before, after].find((group) => group && sentence(group[0]?.index ?? 0) === here);
    // A new line or sentence that only says the time still belongs to the one day above it.
    const only = groups.length === 1 && groups[0]?.length === 1 ? groups[0] : undefined;
    const group = inside ?? nextTo ?? same ?? only;
    if (group) timesOf.set(group, [...(timesOf.get(group) ?? []), time]);
    else alone.push(time);
  }
  const negated = (index: number, end: number) => {
    const from = Math.max(
      ...[...text.slice(0, index).matchAll(/[.!?;\n]|,\s|\bbut\b|\bhowever\b/gi)].map((m) => m.index + m[0].length),
      0,
    );
    const rest = text.slice(end);
    const to = end + (/[.!?;\n]|,\s|\bbut\b|\bhowever\b/i.exec(rest)?.index ?? rest.length);
    return NOT.test(text.slice(from, to)) && !/\b(?:why not|not sure|if not|or not)\b/i.test(text.slice(from, to));
  };
  const mentions: Mention[] = [];
  for (const group of groups)
    for (const day of group) {
      if (day.each) continue;
      const not = negated(day.index, day.end);
      const base = {
        index: day.index,
        from: day.from,
        to: day.to,
        ...(day.bound === undefined ? {} : { bound: day.bound }),
        ...(day.over ? { over: true } : {}),
        ...(not ? { not: true } : {}),
      };
      const said = day.said.trim();
      const its = timesOf.get(group) ?? [];
      if (its.length === 0) mentions.push({ ...base, said });
      for (const time of its) {
        const { bound: _bound, ...free } = base;
        mentions.push({ ...free, said: [said, time.said.trim()].filter(Boolean).join(' '), time: time.clock });
      }
    }
  for (const time of alone)
    mentions.push({
      said: time.said.trim(),
      index: time.index,
      time: time.clock,
      ...(negated(time.index, time.end) ? { not: true } : {}),
    });
  return mentions.sort((a, b) => a.index - b.index);
}
