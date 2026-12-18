// Discrete times to offer under a calendar policy (S13.6, PANT-2941).
//
// Never a range: two or three segments of the policy's size, each inside the operator's working hours,
// outside every hard block and approval-only window, clear of every busy interval of every listed calendar,
// inside the other side's waking hours, and labelled in the operator's zone and the other side's. When fewer
// than two fit, the policy's fallbacks follow in its order: the operator's evening as the other side's
// morning, an async video, or a screener call no sooner than the policy's lead days. A time someone asked for
// inside a hard block is refused, whoever asks; the block always holds.
import type { BusyInterval } from '../contracts/calendar.js';
import {
  type CalendarPolicy,
  minutesOf,
  type PolicyFallback,
  type PolicyWindow,
  WEEKDAYS,
  type Weekday,
} from './schema.js';

/** One offered segment: UTC instants and its words in both zones. */
export interface OfferedSegment {
  start: string;
  end: string;
  /** e.g. `Thu Dec 17, 2:00–3:00 PM CT` then, when the other side's zone is known and differs, theirs. */
  label: string;
}

export type FallbackOffer =
  | { kind: 'evening_window'; segments: OfferedSegment[] }
  | { kind: 'async_video' }
  | { kind: 'screener_call'; earliest: string; label: string };

/** Why a time someone asked for cannot be offered. */
export type RequestRefusal = 'hard_block' | 'approval_only' | 'busy' | 'outside_hours' | 'too_soon';

export interface Proposal {
  /** Ordinary segments, 0 to `count`; at least two, or the fallbacks are given too. */
  segments: OfferedSegment[];
  fallbacks: FallbackOffer[];
  /** Set when a requested time cannot be offered; the reason is for the draft and the operator. */
  requested?: { allowed: true } | { allowed: false; why: RequestRefusal };
  /** False when a calendar could not be read: nothing ordinary is offered then. */
  busyComplete: boolean;
}

export interface ProposeOptions {
  policy: CalendarPolicy;
  busy: readonly BusyInterval[];
  /** False when a listed calendar could not be read. Then no ordinary time is offered. */
  busyComplete?: boolean;
  now: number;
  /** How many days ahead to look, counted in the operator's zone. Default 14. */
  daysAhead?: number;
  /** Minimum notice before an offered time, in hours. Default 4. */
  noticeHours?: number;
  /** The other side's IANA zone, when known. */
  counterpartyZone?: string;
  /** A start someone asked for (UTC instant). */
  requested?: string;
  /** At most this many segments. Default 3. */
  count?: number;
}

const MINUTE = 60_000;
const DAY_MS = 86_400_000;
const MIN_SEGMENTS = 2;

interface Local {
  y: number;
  m: number;
  d: number;
  weekday: Weekday;
  minutes: number;
}

function partsIn(ms: number, zone: string): Local {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    y: Number(get('year')),
    m: Number(get('month')),
    d: Number(get('day')),
    weekday: get('weekday').slice(0, 3).toLowerCase() as Weekday,
    minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')),
  };
}

/** The UTC instant of a wall-clock time in `zone`; on a clock change, the earlier valid reading. */
export function zonedInstant(y: number, m: number, d: number, minutes: number, zone: string): number {
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const seen = partsIn(guess, zone);
    const seenWall = Date.UTC(seen.y, seen.m - 1, seen.d, 0, seen.minutes);
    const diff = wall - seenWall;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

function inWindows(windows: readonly PolicyWindow[], day: Weekday, from: number, to: number): boolean {
  return windows.some((w) => w.days.includes(day) && overlaps(from, to, minutesOf(w.start), minutesOf(w.end)));
}

/** A zone as a person reads it: `CT`, `ET`, or the offset and the city (`GMT+4 Dubai`). */
export function zoneLabel(zone: string, at: number): string {
  const name = (style: 'shortGeneric' | 'short') =>
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: style, hour: 'numeric' })
      .formatToParts(new Date(at))
      .find((p) => p.type === 'timeZoneName')?.value ?? zone;
  const generic = name('shortGeneric');
  if (/^[A-Z]{2,4}$/.test(generic)) return generic;
  const short = name('short');
  if (/^[A-Z]{2,5}$/.test(short)) return short;
  const city = zone.split('/').at(-1)?.replace(/_/g, ' ');
  return city === undefined || city === zone ? short : `${short} ${city}`;
}

function span(start: number, end: number, zone: string): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  const [from, to] = [time.format(new Date(start)), time.format(new Date(end))];
  const fromAmPm = from.slice(-2);
  const shown = fromAmPm === to.slice(-2) ? from.slice(0, -3) : from;
  return `${day.format(new Date(start))}, ${shown}–${to} ${zoneLabel(zone, start)}`;
}

/** The words for a segment in the operator's zone, and in the other side's when known and different. */
export function segmentLabel(start: number, end: number, operatorZone: string, counterpartyZone?: string): string {
  const own = span(start, end, operatorZone);
  if (counterpartyZone === undefined) return own;
  const theirs = span(start, end, counterpartyZone);
  const sameOffset = partsIn(start, operatorZone).minutes === partsIn(start, counterpartyZone).minutes;
  return sameOffset ? own : `${own} (${theirs})`;
}

interface Checker {
  why(start: number): RequestRefusal | undefined;
}

function checker(opts: ProposeOptions): Checker {
  const { policy } = opts;
  const seg = policy.segment_minutes;
  const earliest = opts.now + (opts.noticeHours ?? 4) * 3_600_000;
  const busy = opts.busy.map((b) => [Date.parse(b.start), Date.parse(b.end)] as const);
  return {
    why(start) {
      const end = start + seg * MINUTE;
      const local = partsIn(start, policy.time_zone);
      const localEnd = local.minutes + seg;
      if (inWindows(policy.hard_blocks, local.weekday, local.minutes, localEnd)) return 'hard_block';
      if (inWindows(policy.approval_only, local.weekday, local.minutes, localEnd)) return 'approval_only';
      if (start < earliest) return 'too_soon';
      if (busy.some(([b0, b1]) => overlaps(start, end, b0, b1))) return 'busy';
      if (opts.counterpartyZone !== undefined) {
        const theirs = partsIn(start, opts.counterpartyZone);
        const hours = policy.counterparty_hours;
        if (theirs.minutes < minutesOf(hours.start) || theirs.minutes + seg > minutesOf(hours.end))
          return 'outside_hours';
      }
      return undefined;
    },
  };
}

/** Segment starts inside a daily `{ start, end }` window on the given days, for every day of the range. */
function starts(
  opts: ProposeOptions,
  daily: { days: readonly Weekday[]; start: string; end: string },
  daysAhead: number,
): number[] {
  const { policy } = opts;
  const seg = policy.segment_minutes;
  const today = partsIn(opts.now, policy.time_zone);
  const out: number[] = [];
  for (let i = 0; i <= daysAhead; i++) {
    const noon = Date.UTC(today.y, today.m - 1, today.d + i, 12);
    const date = new Date(noon);
    const [y, m, d] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    const weekday = WEEKDAYS[(date.getUTCDay() + 6) % 7] as Weekday;
    if (!daily.days.includes(weekday)) continue;
    for (let t = minutesOf(daily.start); t + seg <= minutesOf(daily.end); t += seg)
      out.push(zonedInstant(y, m, d, t, policy.time_zone));
  }
  return out;
}

/** At most one per day first, then the earliest of the rest. */
function spread(candidates: readonly number[], zone: string, count: number): number[] {
  const picked: number[] = [];
  const days = new Set<string>();
  for (const c of candidates) {
    if (picked.length >= count) break;
    const p = partsIn(c, zone);
    const key = `${p.y}-${p.m}-${p.d}`;
    if (days.has(key)) continue;
    days.add(key);
    picked.push(c);
  }
  for (const c of candidates) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked.sort((a, b) => a - b);
}

/**
 * Why one start cannot be offered under the policy (blocks, approval-only, notice, busy, the other side's
 * hours, outside working hours), or undefined when it can. Used on a provider's own free times too.
 */
export function refusalOf(opts: ProposeOptions, start: number): RequestRefusal | undefined {
  const { policy } = opts;
  const why = checker(opts).why(start);
  if (why !== undefined) return why;
  const local = partsIn(start, policy.time_zone);
  const wh = policy.working_hours;
  if (!wh.days.includes(local.weekday)) return 'outside_hours';
  if (local.minutes < minutesOf(wh.start) || local.minutes + policy.segment_minutes > minutesOf(wh.end))
    return 'outside_hours';
  return undefined;
}

/** The screener-call fallback: its earliest instant and its words, `from Mon Dec 21` in the operator's zone. */
function screenerCall(policy: CalendarPolicy, now: number): Extract<FallbackOffer, { kind: 'screener_call' }> {
  const earliest = now + policy.screener_call_min_lead_days * DAY_MS;
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: policy.time_zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(earliest));
  return { kind: 'screener_call', earliest: new Date(earliest).toISOString(), label: `from ${date}` };
}

/**
 * The fallbacks of a policy that need no calendar (PANT-2946, S13.8): an async video and a screener call, in the
 * policy's order, when it has them on. A context-first ask offers these instead of a time.
 */
export function policyFallbacks(policy: CalendarPolicy, now: number): FallbackOffer[] {
  const out: FallbackOffer[] = [];
  for (const kind of policy.fallbacks as readonly PolicyFallback[]) {
    if (kind === 'async_video') out.push({ kind });
    else if (kind === 'screener_call') out.push(screenerCall(policy, now));
  }
  return out;
}

/** Proposes discrete segments, and the fallbacks when fewer than two fit. */
export function proposeSlots(opts: ProposeOptions): Proposal {
  const { policy } = opts;
  const count = Math.max(MIN_SEGMENTS, Math.min(opts.count ?? 3, 3));
  const daysAhead = opts.daysAhead ?? 14;
  const seg = policy.segment_minutes * MINUTE;
  const busyComplete = opts.busyComplete ?? true;
  const check = checker(opts);
  const segment = (start: number): OfferedSegment => ({
    start: new Date(start).toISOString(),
    end: new Date(start + seg).toISOString(),
    label: segmentLabel(start, start + seg, policy.time_zone, opts.counterpartyZone),
  });

  let requested: Proposal['requested'];
  let first: number | undefined;
  if (opts.requested !== undefined) {
    const at = Date.parse(opts.requested);
    const why = refusalOf(opts, at);
    requested = why === undefined ? { allowed: true } : { allowed: false, why };
    if (why === undefined && busyComplete) first = at;
  }

  const ordinary = busyComplete
    ? starts(opts, policy.working_hours, daysAhead).filter((s) => s !== first && check.why(s) === undefined)
    : [];
  const picked =
    first === undefined
      ? spread(ordinary, policy.time_zone, count)
      : [first, ...spread(ordinary, policy.time_zone, count - 1)];
  const segments = picked.map(segment);
  if (segments.length >= MIN_SEGMENTS)
    return { segments, fallbacks: [], busyComplete, ...(requested ? { requested } : {}) };

  const fallbacks: FallbackOffer[] = [];
  for (const kind of policy.fallbacks as readonly PolicyFallback[]) {
    if (kind === 'evening_window' && policy.evening_window !== undefined && busyComplete) {
      const evening = starts(opts, { days: WEEKDAYS, ...policy.evening_window }, daysAhead).filter(
        (s) => check.why(s) === undefined,
      );
      const chosen = spread(evening, policy.time_zone, count).map(segment);
      if (chosen.length > 0) fallbacks.push({ kind, segments: chosen });
    } else if (kind === 'async_video') {
      fallbacks.push({ kind });
    } else if (kind === 'screener_call') {
      fallbacks.push(screenerCall(policy, opts.now));
    }
  }
  return { segments, fallbacks, busyComplete, ...(requested ? { requested } : {}) };
}
