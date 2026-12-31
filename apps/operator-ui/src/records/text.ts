// Words for the call records screens (calls, call detail, messages), built from trusted codes and
// times only. Caller text never passes through here; it goes through `UntrustedText`.
import type { CallOutcome } from '../api/operations';
import type { Outcome } from '../live/reduce';
import { clock, outcomeText, words } from '../live/text';

/** A page of `calls.list` and its largest size (the operation's `limit` cap). */
export const PAGE = 50;
export const MAX_PAGE = 500;

/** Shown in place of transcript and message text when the token lacks `read_sensitive`. */
export const WITHHELD = 'This device may not read transcripts';

/** The stored outcome in the live panel's shape, so both say a call's end the same way. */
export function toOutcome(outcome: CallOutcome): Outcome {
  switch (outcome.kind) {
    case 'forwarded':
      return { outcome: 'forwarded', targetId: outcome.targetId, reached: outcome.reached, endedAt: null };
    case 'message_taken':
      return { outcome: 'message_taken', why: outcome.why, messageId: outcome.messageId, endedAt: null };
    default:
      return { outcome: 'ended', why: outcome.why, endedAt: null };
  }
}

/** One line for a list row: "forwarded, reached", "message taken (no fit)", "ended (limit reached)". */
export function outcomeLine(outcome: CallOutcome): string {
  switch (outcome.kind) {
    case 'forwarded': {
      const reached = { yes: 'reached', no: 'not reached', unknown: 'result unknown' }[outcome.reached] ?? '';
      return reached ? `forwarded, ${reached}` : 'forwarded';
    }
    case 'message_taken':
      return outcome.why ? `message taken (${words(outcome.why)})` : 'message taken';
    default:
      return outcome.why ? `ended (${words(outcome.why)})` : 'ended';
  }
}

/** The headline and second line, as the live panel's outcome card words them. */
export function outcomeDetail(outcome: CallOutcome): { title: string; detail: string } {
  return outcomeText(toOutcome(outcome));
}

/** The semantic colour class for an outcome: forwarded or finished is good, a message is news, any other end a warning. */
export function outcomeTone(outcome: CallOutcome): 'ok' | 'info' | 'warn' {
  if (outcome.kind === 'forwarded') return outcome.reached === 'no' ? 'warn' : 'ok';
  if (outcome.kind === 'message_taken') return 'info';
  return !outcome.why || outcome.why === 'completed' ? 'ok' : 'warn';
}

export const OUTCOME_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'forwarded', label: 'Forwarded' },
  { value: 'message_taken', label: 'Message taken' },
  { value: 'ended', label: 'Ended' },
  { value: 'missed', label: 'Missed' },
] as const;

export type OutcomeFilter = (typeof OUTCOME_FILTERS)[number]['value'];

const ms = (iso: string): number | null => {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? null : value;
};

/** The call's length as `mm:ss`, or empty when a time is unreadable. */
export function duration(startedAt: string, endedAt: string): string {
  const start = ms(startedAt);
  const end = ms(endedAt);
  return start === null || end === null ? '' : clock(end - start);
}

/** The time today; the weekday, date and time otherwise. */
export function when(iso: string, now: Date = new Date()): string {
  const value = ms(iso);
  if (value === null) return '';
  const date = new Date(value);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay(date, now)) return time;
  const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day}, ${time}`;
}

/** A list row's time with its day, today's too: "Today, 11:22 AM". */
export function whenInList(iso: string, now: Date = new Date()): string {
  return isToday(iso, now) ? `Today, ${when(iso, now)}` : when(iso, now);
}

/** A time zone as people say it ("Central Time"); the zone's own name where the browser has no words for it. */
export function zoneWords(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat([], { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts();
    return parts.find((part) => part.type === 'timeZoneName')?.value ?? zone;
  } catch {
    return zone;
  }
}

/**
 * What stands beside a meeting's time, which is in the reader's own zone: the zone's name where the guest's clock
 * shows the same, and otherwise the guest's own time, so that nobody reads their hour with the guest's zone on it.
 */
export function guestTime(iso: string, zone: string): string {
  const value = ms(iso);
  if (value === null) return '';
  const date = new Date(value);
  const at = (timeZone?: string) =>
    date.toLocaleString([], { timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  try {
    if (at(zone) === at()) return zoneWords(zone);
    const time = date.toLocaleTimeString([], { timeZone: zone, hour: 'numeric', minute: '2-digit' });
    const day = (timeZone?: string) => date.toLocaleDateString([], { timeZone, weekday: 'short' });
    return `${day(zone) === day() ? time : `${day(zone)}, ${time}`} for the guest (${zoneWords(zone)})`;
  } catch {
    return `The guest's time zone: ${zone}`;
  }
}

export function isToday(iso: string, now: Date = new Date()): boolean {
  const value = ms(iso);
  return value !== null && sameDay(new Date(value), now);
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** The first characters of the rules hash, enough to compare two calls by eye. */
export function shortHash(hash: string): string {
  return hash.length > 8 ? `${hash.slice(0, 8)}…` : hash;
}

/** A counter name as words: `turns`, `tool calls`. */
export function counterLabel(name: string): string {
  return /^[A-Za-z][A-Za-z_]{0,40}$/.test(name) ? name.replaceAll('_', ' ') : 'other';
}
