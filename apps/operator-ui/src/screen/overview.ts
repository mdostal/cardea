// What the call screen's overview shows (s24-screen-shell), from the `screen.show` answer and the live panel's
// stream: who is on (the latest `meeting.people` roster of this meeting, else the one `screen.show` saw), and the
// time left. Pure: no clock, no React. Names stay outside text; they are only ever shown through `UntrustedText`.
import type { StreamEvent } from '../api/events';
import { type ScreenShow, type Untrusted, type UntrustedText, untrustedAt } from '../api/operations';

export interface Roster {
  names: UntrustedText[];
  /** Everyone besides the assistant, recorders included. */
  count: number;
  recorders: number;
  /** False when some names could not be read: `count` is then more than the names. */
  complete: boolean;
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

function namesIn(untrusted: Untrusted, prefix: string): UntrustedText[] {
  const names: { at: number; text: UntrustedText }[] = [];
  for (const key of Object.keys(untrusted)) {
    const match = /^(.*)\[(\d+)\]$/.exec(key);
    if (match?.[1] !== prefix) continue;
    const text = untrustedAt(untrusted, key);
    if (text) names.push({ at: Number(match[2]), text });
  }
  return names.sort((a, b) => a.at - b.at).map((name) => name.text);
}

/** Who is on: the latest roster event of this meeting wins over what `screen.show` saw when it was asked. */
export function rosterOf(
  events: readonly StreamEvent[],
  meetingId: string,
  shown: { data: ScreenShow; untrusted: Untrusted } | null,
): Roster | null {
  const latest = events.findLast((event) => event.type === 'meeting.people' && event.meetingId === meetingId);
  if (latest) {
    const recorders = count(latest.data.recorders);
    return {
      names: namesIn(latest.untrusted, 'names'),
      count: count(latest.data.people) + recorders,
      recorders,
      complete: latest.data.complete === true,
    };
  }
  const people = shown?.data.people;
  if (!shown || !people) return null;
  return {
    names: namesIn(shown.untrusted, 'people.names'),
    count: people.count,
    recorders: people.recorders,
    complete: people.complete,
  };
}

const MINUTE = 60_000;

function span(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/**
 * The band's time: minutes left until the scheduled end, "over by N min" after it, or the time since the start
 * when no end is known. Before the start it says when it starts.
 */
export function timeText(now: number, startsAt: string, endsAt: string | null): string {
  const start = Date.parse(startsAt);
  const end = endsAt ? Date.parse(endsAt) : Number.NaN;
  if (!Number.isNaN(end)) {
    if (now <= end) {
      if (!Number.isNaN(start) && now < start) return `Starts in ${span(start - now + MINUTE - 1)}`;
      return `${span(end - now + MINUTE - 1)} left`;
    }
    return `Over by ${span(now - end)}`;
  }
  if (Number.isNaN(start)) return 'No times known';
  if (now < start) return `Starts in ${span(start - now + MINUTE - 1)}`;
  return `${span(now - start)} since the start`;
}

/** "3 people, 1 recorder": the band's count, recorders apart. */
export function peopleText(roster: Roster | null): string {
  if (roster === null) return 'Nobody seen yet';
  const people = roster.count - roster.recorders;
  const who = `${people} ${people === 1 ? 'person' : 'people'}`;
  return roster.recorders === 0
    ? who
    : `${who}, ${roster.recorders} ${roster.recorders === 1 ? 'recorder' : 'recorders'}`;
}
