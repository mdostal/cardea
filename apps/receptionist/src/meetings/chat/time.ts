// Placing the times of a saved chat (PANT-2758). A copied chat says "10:02 AM" without a day, and a chat
// saved with a recording says "00:12:34" from its start; the meeting gives the day and the start, and
// the operator's time zone turns a clock time into an instant.

export interface LocalDate {
  year: number;
  month: number;
  day: number;
}

/** True when `zone` is an IANA time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The time zone of the machine that runs Cardea. */
export const machineTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

function partsIn(ms: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

const offsetAt = (ms: number, zone: string): number => {
  const p = partsIn(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

/** The instant a wall clock in `zone` shows `seconds` after midnight of `date`. */
export function wallClock(date: LocalDate, seconds: number, zone: string): number {
  const asUtc = Date.UTC(date.year, date.month - 1, date.day) + seconds * 1000;
  // Twice: the first guess may fall on the other side of a change of the clocks.
  const first = asUtc - offsetAt(asUtc, zone);
  return asUtc - offsetAt(first, zone);
}

/** The calendar day `ms` falls on in `zone`. */
export function localDate(ms: number, zone: string): LocalDate {
  const { year, month, day } = partsIn(ms, zone);
  return { year, month, day };
}

/** Seconds after midnight in `zone` at `ms`. */
export function localSeconds(ms: number, zone: string): number {
  const { hour, minute, second } = partsIn(ms, zone);
  return hour * 3600 + minute * 60 + second;
}

/** The day after `date`. */
export function nextDay(date: LocalDate): LocalDate {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

const LOCAL_START = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

/** `2026-12-16`, or with a start `2026-12-16T18:30`: a day and, when given, its local time. */
export function readLocalStart(text: string): { date: LocalDate; seconds?: number } | undefined {
  const match = text.trim().match(LOCAL_START);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return undefined;
  }
  const date = { year, month, day };
  if (match[4] === undefined) return { date };
  const [hour, minute] = [Number(match[4]), Number(match[5])];
  if (hour > 23 || minute > 59) return undefined;
  return { date, seconds: hour * 3600 + minute * 60 };
}
