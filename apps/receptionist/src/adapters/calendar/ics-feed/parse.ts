// iCalendar (.ics) parser for `calendar.ics-feed` (plan section 4.5, J3.20, J3.21, J3.23, J3.27).
//
// This is the ONLY file in the repository that imports `ical.js` (checked by J3.27).
// - Parses VCALENDAR with `ical.js`, registers VTIMEZONEs, resolves IANA time zones.
// - Drops all-day events (DATE-only DTSTART).
// - Expands recurring events strictly inside the requested window.
// - Applies RECURRENCE-ID overrides (moved or cancelled occurrences) keeping `originalStart`.
// - Skips malformed VEVENTs without failing the rest, counting them and setting `complete: false`.
import ICAL from 'ical.js';
import {
  type CalendarEvent,
  CalendarEventSchema,
  type CalendarEventStatus,
  type CalendarListResult,
  CalendarReadError,
  type CalendarWindow,
} from '../../../contracts/calendar.js';

/** Safety bound on recurrence iterations per VEVENT to prevent runaway RRULEs. */
const MAX_RECURRENCE_ITERATIONS = 5000;

export interface ParseIcsOptions {
  window: CalendarWindow;
  /** Default IANA time zone for floating-time events (defaults to UTC). */
  defaultTimeZone?: string;
  /** True when the HTTP response was truncated at the size cap. */
  truncated?: boolean;
}

/**
 * Computes the UTC offset in milliseconds for an IANA time zone at a given local wall-clock instant.
 * Used when a VEVENT specifies a TZID without an embedded VTIMEZONE (or for floating times).
 */
function wallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(guessUtc));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const renderedAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const offsetMs = renderedAsUtc - guessUtc;
  return guessUtc - offsetMs;
}

/** Converts an `ICAL.Time` to a UTC ISO-8601 string, handling VTIMEZONE, IANA TZIDs and floating time. */
function icalTimeToUtcIso(time: ICAL.Time, defaultTimeZone: string, explicitTzid?: string): string {
  const zone = time.zone;
  const rawTzid = zone?.tzid;
  const tzid = rawTzid && rawTzid !== 'floating' ? rawTzid : explicitTzid;
  if (tzid === 'Z' || tzid === 'UTC' || tzid === 'Etc/UTC') {
    return time.toJSDate().toISOString();
  }
  if (!tzid || tzid === 'floating') {
    if (defaultTimeZone === 'UTC') {
      return new Date(Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second)).toISOString();
    }
    return new Date(
      wallClockToUtcMs(time.year, time.month, time.day, time.hour, time.minute, time.second, defaultTimeZone),
    ).toISOString();
  }
  // If VTIMEZONE was registered in ICAL.TimezoneService, `toJSDate()` uses it directly.
  if (zone && rawTzid !== 'floating' && ICAL.TimezoneService.has(tzid)) {
    return time.toJSDate().toISOString();
  }
  // Fallback: resolve IANA TZID via Node's built-in Intl.DateTimeFormat.
  return new Date(
    wallClockToUtcMs(time.year, time.month, time.day, time.hour, time.minute, time.second, tzid),
  ).toISOString();
}

function tzidParam(prop: ICAL.Property | null | undefined): string | undefined {
  const raw = prop?.getParameter('tzid');
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
}

function stripMailto(raw: string): string {
  return raw
    .trim()
    .replace(/^mailto:/i, '')
    .trim();
}

function mapStatus(raw: string | null | undefined): CalendarEventStatus {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'CANCELLED') return 'cancelled';
  if (upper === 'TENTATIVE') return 'tentative';
  return 'confirmed';
}

function extractOrganiser(vevent: ICAL.Component): { address: string } | undefined {
  const prop = vevent.getFirstProperty('organizer');
  if (!prop) return undefined;
  const val = prop.getFirstValue();
  if (typeof val !== 'string') return undefined;
  const address = stripMailto(val);
  return address ? { address } : undefined;
}

function extractAttendees(vevent: ICAL.Component): CalendarEvent['attendees'] {
  const props = vevent.getAllProperties('attendee');
  const out: CalendarEvent['attendees'] = [];
  for (const prop of props) {
    const val = prop.getFirstValue();
    if (typeof val !== 'string') continue;
    const address = stripMailto(val);
    const said = prop.getParameter('partstat');
    const declined = typeof said === 'string' && said.toUpperCase() === 'DECLINED';
    if (address) out.push(declined ? { address, declined } : { address });
  }
  return out;
}

function extractSequence(vevent: ICAL.Component): number {
  const raw = vevent.getFirstPropertyValue('sequence');
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  if (typeof raw === 'string') {
    const n = Number.parseInt(raw, 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return 0;
}

function extractString(vevent: ICAL.Component, name: string): string {
  const raw = vevent.getFirstPropertyValue(name);
  return typeof raw === 'string' ? raw : '';
}

/** The CLASS of an event. One it does not know counts as private (RFC 5545); a feed that says nothing is not guessed. */
function extractPrivate(vevent: ICAL.Component): boolean | undefined {
  const mark = extractString(vevent, 'class').trim().toUpperCase();
  return mark === '' ? undefined : mark !== 'PUBLIC';
}

function buildCalendarEvent(
  vevent: ICAL.Component,
  startIso: string,
  endIso: string,
  originalStartIso: string,
): CalendarEvent {
  const uid = extractString(vevent, 'uid').trim();
  if (!uid) throw new Error('missing uid');
  const status = mapStatus(extractString(vevent, 'status'));
  const sequence = extractSequence(vevent);
  const organiser = extractOrganiser(vevent);
  const attendees = extractAttendees(vevent);
  const text = {
    summary: extractString(vevent, 'summary'),
    description: extractString(vevent, 'description'),
    location: extractString(vevent, 'location'),
  };
  const hidden = extractPrivate(vevent);
  // A feed lists what each guest answered, but not whose calendar it is, so `answer` stays unset (PANT-4248).
  const candidate: CalendarEvent = {
    uid,
    originalStart: originalStartIso,
    start: startIso,
    end: endIso,
    status,
    sequence,
    ...(organiser ? { organiser } : {}),
    attendees,
    text,
    ...(hidden === undefined ? {} : { private: hidden }),
  };
  return CalendarEventSchema.parse(candidate);
}

/**
 * When a feed is truncated at the size cap, salvages complete `BEGIN:VEVENT ... END:VEVENT` blocks
 * and header properties so we can return what arrived with `complete: false`.
 */
function repairTruncatedIcs(raw: string): string {
  const lastEnd = raw.lastIndexOf('END:VEVENT');
  if (lastEnd === -1) {
    return `${raw}\r\nEND:VCALENDAR\r\n`;
  }
  return `${raw.slice(0, lastEnd + 'END:VEVENT'.length)}\r\nEND:VCALENDAR\r\n`;
}

/**
 * Parses an ICS string into `CalendarListResult` within `options.window`.
 * Throws `CalendarReadError('invalid_calendar')` if the input is not a calendar at all.
 */
export function parseIcsEvents(rawText: string, options: ParseIcsOptions): CalendarListResult {
  const defaultTimeZone = options.defaultTimeZone ?? 'UTC';
  const windowFromMs = Date.parse(options.window.from);
  const windowToMs = Date.parse(options.window.to);
  if (Number.isNaN(windowFromMs) || Number.isNaN(windowToMs)) {
    throw new CalendarReadError('invalid_calendar');
  }

  const trimmed = rawText.trim();
  if (!trimmed.includes('BEGIN:VCALENDAR')) {
    throw new CalendarReadError('invalid_calendar');
  }

  const textToParse = options.truncated ? repairTruncatedIcs(rawText) : rawText;

  let root: ICAL.Component;
  try {
    const jcal = ICAL.parse(textToParse);
    root = new ICAL.Component(jcal);
    if (root.name !== 'vcalendar') {
      throw new CalendarReadError('invalid_calendar');
    }
  } catch (err) {
    if (err instanceof CalendarReadError) throw err;
    throw new CalendarReadError('invalid_calendar');
  }

  // Register any embedded VTIMEZONE components.
  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    try {
      const tz = new ICAL.Timezone(vtz);
      if (tz.tzid) ICAL.TimezoneService.register(tz);
    } catch {
      // Ignore malformed VTIMEZONE; Intl fallback handles standard IANA zones.
    }
  }

  const allVevents = root.getAllSubcomponents('vevent');
  const masters: ICAL.Component[] = [];
  // Keyed by `${uid}\0${originalStartIso}` -> exception VEVENT
  const exceptions = new Map<string, ICAL.Component>();
  const exceptionKeysByUid = new Map<string, Set<string>>();

  let skipped = 0;
  let complete = !options.truncated;

  for (const vevent of allVevents) {
    try {
      const recIdProp = vevent.getFirstProperty('recurrence-id');
      if (recIdProp) {
        const uid = extractString(vevent, 'uid').trim();
        const recTime = recIdProp.getFirstValue();
        if (!uid || !(recTime instanceof ICAL.Time)) {
          skipped++;
          complete = false;
          continue;
        }
        if (recTime.isDate) continue; // All-day recurrence exception: drop.
        const origIso = icalTimeToUtcIso(recTime, defaultTimeZone, tzidParam(recIdProp));
        const key = `${uid}\0${origIso}`;
        exceptions.set(key, vevent);
        let set = exceptionKeysByUid.get(uid);
        if (!set) {
          set = new Set();
          exceptionKeysByUid.set(uid, set);
        }
        set.add(key);
      } else {
        masters.push(vevent);
      }
    } catch {
      skipped++;
      complete = false;
    }
  }

  const events: CalendarEvent[] = [];
  const consumedExceptions = new Set<string>();

  const overlapsWindow = (startMs: number, endMs: number): boolean => {
    if (endMs === startMs) return startMs >= windowFromMs && startMs <= windowToMs;
    return endMs > windowFromMs && startMs < windowToMs;
  };

  for (const vevent of masters) {
    try {
      const uid = extractString(vevent, 'uid').trim();
      if (!uid) {
        skipped++;
        complete = false;
        continue;
      }
      const dtstartProp = vevent.getFirstProperty('dtstart');
      if (!dtstartProp) {
        skipped++;
        complete = false;
        continue;
      }
      const startTime = dtstartProp.getFirstValue();
      if (!(startTime instanceof ICAL.Time)) {
        skipped++;
        complete = false;
        continue;
      }
      // Drop all-day events (DATE-only DTSTART).
      if (startTime.isDate) {
        continue;
      }

      const icalEvent = new ICAL.Event(vevent);
      const startTzid = tzidParam(dtstartProp);
      const endTzid = tzidParam(vevent.getFirstProperty('dtend')) ?? startTzid;
      const startIso0 = icalTimeToUtcIso(startTime, defaultTimeZone, startTzid);
      const endTime = icalEvent.endDate;
      const endIso0 = endTime ? icalTimeToUtcIso(endTime, defaultTimeZone, endTzid) : startIso0;
      const durationMs = Math.max(0, Date.parse(endIso0) - Date.parse(startIso0));

      if (!icalEvent.isRecurring()) {
        const startMs = Date.parse(startIso0);
        const endMs = startMs + durationMs;
        if (overlapsWindow(startMs, endMs)) {
          events.push(buildCalendarEvent(vevent, startIso0, endIso0, startIso0));
        }
        continue;
      }

      // Collect EXDATE instants to exclude.
      const exdates = new Set<string>();
      for (const exProp of vevent.getAllProperties('exdate')) {
        for (const val of exProp.getValues()) {
          if (val instanceof ICAL.Time && !val.isDate) {
            exdates.add(icalTimeToUtcIso(val, defaultTimeZone));
          }
        }
      }

      // Expand recurrence strictly inside the window.
      const iterator = icalEvent.iterator();
      let iterations = 0;
      while (iterations < MAX_RECURRENCE_ITERATIONS) {
        iterations++;
        const next = iterator.next();
        if (!next) break;
        const occOrigIso = icalTimeToUtcIso(next, defaultTimeZone);
        const occOrigMs = Date.parse(occOrigIso);
        // Stop once we are past the window end (allowing for exceptions that may have moved into the window).
        if (occOrigMs > windowToMs + 24 * 60 * 60 * 1000) break;
        if (exdates.has(occOrigIso)) continue;

        const exKey = `${uid}\0${occOrigIso}`;
        const override = exceptions.get(exKey);
        if (override) {
          consumedExceptions.add(exKey);
          const ovEvent = new ICAL.Event(override);
          const ovStart = ovEvent.startDate;
          if (!ovStart || ovStart.isDate) continue;
          const ovStartIso = icalTimeToUtcIso(ovStart, defaultTimeZone);
          const ovEndIso = ovEvent.endDate
            ? icalTimeToUtcIso(ovEvent.endDate, defaultTimeZone)
            : new Date(Date.parse(ovStartIso) + durationMs).toISOString();
          if (overlapsWindow(Date.parse(ovStartIso), Date.parse(ovEndIso))) {
            events.push(buildCalendarEvent(override, ovStartIso, ovEndIso, occOrigIso));
          }
        } else {
          const occEndMs = occOrigMs + durationMs;
          if (overlapsWindow(occOrigMs, occEndMs)) {
            events.push(buildCalendarEvent(vevent, occOrigIso, new Date(occEndMs).toISOString(), occOrigIso));
          }
        }
      }
    } catch {
      skipped++;
      complete = false;
    }
  }

  // Handle any standalone RECURRENCE-ID exceptions whose master was not expanded over them.
  for (const [key, override] of exceptions) {
    if (consumedExceptions.has(key)) continue;
    try {
      const origIso = key.split('\0')[1] ?? '';
      const ovEvent = new ICAL.Event(override);
      const ovStart = ovEvent.startDate;
      if (!ovStart || ovStart.isDate) continue;
      const ovStartIso = icalTimeToUtcIso(ovStart, defaultTimeZone);
      const ovEndIso = ovEvent.endDate ? icalTimeToUtcIso(ovEvent.endDate, defaultTimeZone) : ovStartIso;
      if (overlapsWindow(Date.parse(ovStartIso), Date.parse(ovEndIso))) {
        events.push(buildCalendarEvent(override, ovStartIso, ovEndIso, origIso));
      }
    } catch {
      skipped++;
      complete = false;
    }
  }

  return { events, complete, skipped };
}
