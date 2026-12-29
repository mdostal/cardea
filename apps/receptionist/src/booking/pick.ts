// Picks which free slots to offer: enforces the notice period, spreads initial offers across days,
// and surfaces up to three matching slots when the caller names a day or part of the day.
import type { BookingSlot } from '../contracts/booking.js';

interface LocalParts {
  dayKey: string;
  weekday: string;
  hour: number;
  minute: number;
}

function localParts(isoUtc: string, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(isoUtc));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  return {
    dayKey: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: get('weekday').toLowerCase(),
    minute: Number(get('minute')),
    hour,
  };
}

function nextCalendarDay(dayKey: string): string {
  const [y = 0, m = 1, d = 1] = dayKey.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

const WORK_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

/**
 * Keeps the slots inside ordinary working hours, Monday to Friday 09:00-17:00 in `timeZone`: what the calendar
 * policy defaults to, for an operator who has imported none and a calendar that knows no hours of its own.
 */
export function withinWorkingHours(slots: readonly BookingSlot[], timeZone: string): BookingSlot[] {
  return slots.filter((slot) => {
    const start = localParts(slot.start, timeZone);
    if (!WORK_DAYS.includes(start.weekday) || start.hour < 9) return false;
    const minutes = slot.end === undefined ? 0 : (Date.parse(slot.end) - Date.parse(slot.start)) / 60_000;
    return start.hour * 60 + start.minute + minutes <= 17 * 60 && start.hour < 17;
  });
}

/** Keeps only slots at or after `nowMs + noticeHours * 3_600_000`, ordered earliest first. */
export function filterByNotice(slots: readonly BookingSlot[], nowMs: number, noticeHours: number): BookingSlot[] {
  const cutoff = nowMs + noticeHours * 3_600_000;
  return slots.filter((s) => Date.parse(s.start) >= cutoff).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/**
 * Picks at most one slot per day (in `timeZone`) for the first `maxCount` days that have a free
 * time, alternating mornings and afternoons where the day has both (PANT-3418): the first offer
 * prefers a morning, each next one the other half of the day from the one before. Fills up from the
 * earliest remaining slots only when there are fewer days.
 */
export function pickSpreadSlots(eligible: readonly BookingSlot[], timeZone: string, maxCount: number): BookingSlot[] {
  const days = new Map<string, BookingSlot[]>();
  for (const slot of eligible) {
    const { dayKey } = localParts(slot.start, timeZone);
    const day = days.get(dayKey);
    if (day) day.push(slot);
    else days.set(dayKey, [slot]);
  }
  const picked: BookingSlot[] = [];
  let wantMorning = true;
  for (const slots of days.values()) {
    if (picked.length >= maxCount) break;
    const chosen = slots.find((slot) => localParts(slot.start, timeZone).hour < 12 === wantMorning) ?? slots[0];
    if (chosen === undefined) continue;
    picked.push(chosen);
    wantMorning = localParts(chosen.start, timeZone).hour >= 12;
  }
  if (picked.length < maxCount) {
    const pickedSet = new Set(picked);
    for (const slot of eligible) {
      if (picked.length >= maxCount) break;
      if (pickedSet.has(slot)) continue;
      picked.push(slot);
      pickedSet.add(slot);
    }
  }
  // Said earliest first, so "the first one" is the earliest as well as the first one heard (PANT-3880).
  return picked.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** " (today)" or " (tomorrow)" when the time is on that day where the caller is, so a model never has to work it out. */
export function dayWord(isoUtc: string, nowMs: number, timeZone: string): string {
  const today = localParts(new Date(nowMs).toISOString(), timeZone).dayKey;
  const day = localParts(isoUtc, timeZone).dayKey;
  return day === today ? ' (today)' : day === nextCalendarDay(today) ? ' (tomorrow)' : '';
}

type DayPart = 'morning' | 'afternoon' | 'evening';

const WEEKDAY_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:monday|mon)\b/i, 'monday'],
  [/\b(?:tuesday|tues?)\b/i, 'tuesday'],
  [/\b(?:wednesday|wed)\b/i, 'wednesday'],
  [/\b(?:thursday|thurs?)\b/i, 'thursday'],
  [/\b(?:friday|fri)\b/i, 'friday'],
  [/\b(?:saturday|sat)\b/i, 'saturday'],
  [/\b(?:sunday|sun)\b/i, 'sunday'],
];

function parseAsked(line: string): {
  relativeDays: readonly ('today' | 'tomorrow')[];
  weekdays: readonly string[];
  part?: DayPart;
} {
  const relativeDays = (['today', 'tomorrow'] as const).filter((day) => new RegExp(`\\b${day}\\b`, 'i').test(line));
  const weekdays = WEEKDAY_ALIASES.filter(([re]) => re.test(line)).map(([, name]) => name);

  let part: DayPart | undefined;
  if (/\bmorning\b/i.test(line)) part = 'morning';
  else if (/\bafternoon\b/i.test(line)) part = 'afternoon';
  else if (/\bevening\b/i.test(line)) part = 'evening';

  return { relativeDays, weekdays, part };
}

function matchesPart(hour: number, part: DayPart): boolean {
  if (part === 'morning') return hour < 12;
  if (part === 'afternoon') return hour >= 12 && hour < 17;
  return hour >= 17;
}

/**
 * When the caller names a day or part of the day that has free times outside `currentSlots`,
 * returns up to `maxCount` matching slots; otherwise returns undefined. "Tomorrow or Wednesday" asks for
 * either day, and gets a time on each when both have one (PANT-3880).
 */
export function pickAskedSlots(
  line: string,
  eligible: readonly BookingSlot[],
  currentSlots: readonly BookingSlot[],
  nowMs: number,
  timeZone: string,
  maxCount: number,
): BookingSlot[] | undefined {
  const { relativeDays, weekdays, part } = parseAsked(line);
  // A requested move can name a clock time outside the three initial offers.
  const clock = /\b(?:move|reschedule|change)\b.*?\b(?:to|at|for)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(am|pm)?\b/i.exec(
    line,
  );
  const namesDay = relativeDays.length > 0 || weekdays.length > 0;
  if (!namesDay && !part && !clock) return undefined;

  const todayKey = localParts(new Date(nowMs).toISOString(), timeZone).dayKey;
  const dayKeys = relativeDays.map((day) => (day === 'today' ? todayKey : nextCalendarDay(todayKey)));

  const matches = eligible.filter((slot) => {
    const lp = localParts(slot.start, timeZone);
    if (namesDay && !dayKeys.includes(lp.dayKey) && !weekdays.includes(lp.weekday)) return false;
    if (clock) {
      const hour = Number(clock[1]);
      const suffix = clock[3]?.toLowerCase();
      const target = suffix ? (hour % 12) + (suffix === 'pm' ? 12 : 0) : hour;
      if (lp.hour !== target || lp.minute !== Number(clock[2] ?? 0)) return false;
    }
    if (part !== undefined && !matchesPart(lp.hour, part)) return false;
    return true;
  });
  if (matches.length === 0) return undefined;

  const picked =
    relativeDays.length + weekdays.length === 1
      ? spreadInDay(matches, maxCount)
      : pickSpreadSlots(matches, timeZone, maxCount);
  // Nothing changes when these are the times already offered. Offers that do not fit the ask are dropped, also
  // when the times that fit were offered among them (PANT-3423: "Wednesday" hears only Wednesday times).
  const currentStarts = new Set(currentSlots.map((s) => s.start));
  if (picked.length === currentStarts.size && picked.every((s) => currentStarts.has(s.start))) return undefined;
  return picked;
}

/** Times in one day at least this far apart, so two choices are a real choice ("12:00 or 2:00 PM"). */
const APART_MS = 2 * 3_600_000;

/**
 * Up to `maxCount` of one day's free times (PANT-3423): the earliest, then each next one at least two hours
 * after the one before, filled up from the latest remaining when the day is shorter than that.
 */
function spreadInDay(matches: readonly BookingSlot[], maxCount: number): BookingSlot[] {
  const picked: BookingSlot[] = [];
  for (const slot of matches) {
    if (picked.length >= maxCount) break;
    const last = picked.at(-1);
    if (last === undefined || Date.parse(slot.start) - Date.parse(last.start) >= APART_MS) picked.push(slot);
  }
  for (const slot of [...matches].reverse()) {
    if (picked.length >= maxCount) break;
    if (!picked.includes(slot)) picked.push(slot);
  }
  return picked.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
