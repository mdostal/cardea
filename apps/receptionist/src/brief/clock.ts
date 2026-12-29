// Wall-clock arithmetic for the daily brief (PANT-3340): which local day an instant falls on in a time zone,
// and the instant a local wall-clock time happens on a local day. Daylight-saving changes are handled here
// once: a time the clock skips (spring forward) happens at the moment the clock jumps past it, and a time
// the clock shows twice (fall back) happens at its first showing. Either way a day has exactly one due
// instant, so the brief is neither skipped nor sent twice.

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** True when `zone` is an IANA time zone name this runtime knows. */
export function isTimeZone(zone: string): boolean {
  if (zone.length === 0 || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** The local wall clock at `at` in `zone`, as if it were UTC (epoch ms, whole seconds). */
function wallOf(at: number, zone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(new Date(at))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return Date.UTC(
    parts.year as number,
    (parts.month as number) - 1,
    parts.day as number,
    parts.hour as number,
    parts.minute as number,
    parts.second as number,
  );
}

/** The local date (YYYY-MM-DD) at `at` in `zone`. */
export function localDay(at: number, zone: string): string {
  return new Date(wallOf(at, zone)).toISOString().slice(0, 10);
}

/** The local date one day before or after `day`. */
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const HOUR = 3_600_000;

/**
 * The instant (epoch ms) the local wall clock in `zone` first shows `time` (HH:MM) on `day`, or the moment
 * it jumps past it when the clock skips that time.
 */
export function wallInstant(day: string, time: string, zone: string): number {
  const target = Date.parse(`${day}T${time}:00.000Z`);
  if (!Number.isFinite(target)) throw new RangeError(`not a day and time: ${day} ${time}`);
  // Every zone's offset is within ±14 hours, and changes at most once in a day: try the offset of the
  // instants half a day either side, then keep the earliest that shows the time.
  const offsets = new Set([target - 12 * HOUR, target + 12 * HOUR].map((probe) => wallOf(probe, zone) - probe));
  const exact = [...offsets]
    .map((offset) => target - offset)
    .filter((at) => wallOf(at, zone) === target)
    .sort((a, b) => a - b);
  if (exact.length > 0) return exact[0] as number;
  // The clock skips this time: find the first instant whose wall clock is at or past it. Between the two
  // candidates the wall clock only moves forward, so a binary search to the millisecond finds the jump.
  const candidates = [...offsets].map((offset) => target - offset).sort((a, b) => a - b);
  let lo = (candidates[0] as number) - HOUR;
  let hi = (candidates.at(-1) as number) + HOUR;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (wallOf(mid, zone) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The local day `day` in `zone` as [start, end) epoch ms; 23 or 25 hours long on a daylight-saving change. */
export function dayBounds(day: string, zone: string): { start: number; end: number } {
  return { start: wallInstant(day, '00:00', zone), end: wallInstant(shiftDay(day, 1), '00:00', zone) };
}

/** HH:MM at `at` in `zone`, for showing a time in the brief. */
export function localTime(at: number, zone: string): string {
  return new Date(wallOf(at, zone)).toISOString().slice(11, 16);
}

/** One stretch of a zone's clock: up to `until` (epoch ms; null for the last) it is `minutes` ahead of UTC. */
export interface ZoneStretch {
  until: number | null;
  minutes: number;
}

/** How far the clock of `zone` is ahead of UTC from `from` to `to`, a new stretch at each change of the clock. */
export function zoneStretches(from: number, to: number, zone: string): ZoneStretch[] {
  const minutesAt = (at: number) => {
    const whole = Math.floor(at / 1000) * 1000;
    return Math.round((wallOf(whole, zone) - whole) / 60_000);
  };
  const stretches: ZoneStretch[] = [];
  let at = from;
  let minutes = minutesAt(at);
  while (at < to) {
    // No zone changes its clock and back within two weeks.
    const next = Math.min(to, at + 14 * 24 * HOUR);
    if (minutesAt(next) !== minutes) {
      let lo = at;
      let hi = next;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (minutesAt(mid) === minutes) lo = mid;
        else hi = mid;
      }
      stretches.push({ until: hi, minutes });
      minutes = minutesAt(hi);
    }
    at = next;
  }
  return [...stretches, { until: null, minutes }];
}

/** The hour (0 to 23) the clock shows at `at`, by the stretches of its zone. */
export function hourAt(at: number, stretches: readonly ZoneStretch[]): number {
  const minutes = stretches.find(({ until }) => until === null || at < until)?.minutes ?? 0;
  return new Date(at + minutes * 60_000).getUTCHours();
}
