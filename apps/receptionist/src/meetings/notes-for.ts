// Which of the operator's own meetings "Take notes in my meetings" is for (PANT-4248), as pure functions: a Google
// Meet meeting they organised or accepted, on a calendar they switched it on for; or one with a phone number, where the
// operator also allowed notes by phone (PANT-4256); or one of a service they approved for it (PANT-4311). Whatever is unanswered, declined,
// private or not known is never joined, so a stranger who puts an event on their calendar sends nobody anywhere.
import type { CalendarEvent } from '../contracts/calendar.js';
import type { MeetingPlatform } from '../contracts/meeting.js';

/** One meeting as one calendar has it. */
export interface MeetingCopy {
  /** The event and its date: `keyOf` of ./sync.ts. */
  key: string;
  /** The operator's calendar; null for the receptionist's own invitation. */
  calendar: string | null;
  event: CalendarEvent;
  /** What names it: its link, or `phoneKeyOf` its number where it has no link. */
  link: string;
  /** Notes are taken in it by calling its number. */
  byPhone?: boolean;
  /** Whether the operator approved its service for notes; absent while they chose no services (PANT-4311). */
  notes?: boolean;
  platform: MeetingPlatform;
  series: boolean;
}

/** Names a meeting that has a number and no link, for comparing only: the number with its digits. */
export const phoneKeyOf = (dialIn: { e164: string; digits: string } | undefined): string | undefined =>
  dialIn === undefined ? undefined : `tel:${dialIn.e164},${dialIn.digits}`;

/** The same meeting is one group: the same event, or the same link at the same time. */
export function grouped<C extends Pick<MeetingCopy, 'key' | 'link' | 'event'>>(copies: readonly C[]): C[][] {
  let groups: C[][] = [];
  const same = (a: C, b: C) => a.key === b.key || (a.link === b.link && a.event.start === b.event.start);
  for (const copy of copies) {
    // One copy can join two groups that were apart until now.
    const mine = groups.filter((group) => group.some((other) => same(copy, other)));
    groups = [...groups.filter((group) => !mine.includes(group)), [...mine.flat(), copy]];
  }
  return groups;
}

/** `yes`, or why nobody takes notes in it. */
export type NotesAnswer = 'yes' | 'declined' | 'private' | 'unanswered' | 'unknown' | 'no_meet_link';

type Said = Pick<MeetingCopy, 'platform' | 'byPhone' | 'notes'> & { event: Pick<CalendarEvent, 'answer' | 'private'> };

const reached = ({ platform, byPhone, notes }: Said): boolean =>
  notes ?? (platform === 'google_meet' || byPhone === true);

const theirs = ({ event }: Said): boolean =>
  (event.answer === 'organised' || event.answer === 'accepted') && event.private === false;

/** What the copies on the chosen calendars say; a no on one of them counts for all. */
export function notesAnswer(copies: readonly Said[]): NotesAnswer {
  if (copies.some(({ event }) => event.answer === 'declined')) return 'declined';
  if (copies.some(({ event }) => event.private === true)) return 'private';
  if (!copies.some(reached)) return 'no_meet_link';
  if (copies.some((copy) => reached(copy) && theirs(copy))) return 'yes';
  const open = copies.some(({ event }) => event.answer === 'unanswered' || event.answer === 'tentative');
  return open ? 'unanswered' : 'unknown';
}

/** The copy that says yes. */
export const yesOf = <C extends Said>(copies: readonly C[]): C | undefined =>
  copies.find((copy) => reached(copy) && theirs(copy));

/**
 * Whether notes are taken in a meeting by the switch, or why not (PANT-4248). `soon` is planned at the next look at
 * the calendar.
 */
export const NOTES_STATES = [
  'goes',
  'soon',
  'busy',
  'daily_cap',
  'left_out',
  'other_receptionist',
  'declined',
  'private',
  'unanswered',
  'unknown',
  'no_meet_link',
] as const;
export type NotesState = (typeof NOTES_STATES)[number];
