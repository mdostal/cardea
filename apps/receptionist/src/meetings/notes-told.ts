// What the operator hears when nobody takes notes in one of their meetings (PANT-4248): the times and why, and
// where to choose. Nothing of the calendar is in it, because a notice may go to a chat others can read.
import type { Uncovered } from './notes-marks.js';

const at = (iso: string, timeZone: string, day: boolean): string =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    ...(day ? { weekday: 'long', month: 'long', day: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));

const WHY: Readonly<Record<Uncovered['why'], string>> = {
  busy: 'I am in another meeting then',
  daily_cap: 'I already have as many meetings that day as I may join',
};

export function uncoveredText(meetings: readonly Uncovered[], timeZone: string): string {
  const lines = meetings.map(
    ({ startsAt, endsAt, why }) => `- ${at(startsAt, timeZone, true)} to ${at(endsAt, timeZone, false)}: ${WHY[why]}.`,
  );
  const which = meetings.length === 1 ? 'one of your meetings' : `${meetings.length} of your meetings`;
  return [
    `Nobody takes notes in ${which}:`,
    ...lines,
    ...(meetings.some(({ why }) => why === 'busy')
      ? ['To choose, open Meetings in Cardea and press "Take notes here instead".']
      : []),
    ...(meetings.some(({ why }) => why === 'daily_cap')
      ? ['How many meetings a day I may join is under "Take notes in my meetings" on the Meetings page.']
      : []),
  ].join('\n');
}
