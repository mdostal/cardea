// What it does once it is certain that nothing said in a meeting reaches it (PANT-4301). Pure: times and facts in,
// the next step out; the runner takes it.
//
// - Listening, or taking part: nothing in the room, ever. The way in mends itself quietly first; still deaf after
//   that the owner is told once, and when listening is really gone it leaves and comes back once without a word.
// - Running the meeting: it says so, leaves, comes back and goes on; twice at most. Then it says that it cannot go
//   on, leaves, and the owner is told.
// Silence never comes here: `hearing.ts` only calls it deaf when somebody speaks unheard, or nothing could be heard.

import { clockTime } from './cover/ask.js';

/** How long the way in may mend itself before anybody is told, counted from when it was certain. */
export const DEAF_MEND_MS = 15_000;
/** Listening is really gone: only then may a leave and a return be seen while other people talk. */
export const DEAF_GONE_MS = 60_000;
/** How often it rejoins a meeting it runs. */
export const DEAF_REJOINS_MAX = 2;
/** The owner is told once; again only for a new stretch so long after the last notice. */
export const DEAF_TOLD_AGAIN_MS = 10 * 60_000;

export type DeafStep = 'tell' | 'rejoin' | 'say_and_rejoin' | 'give_up';

export interface DeafFacts {
  /** It runs the meeting, and may say so. */
  runs: boolean;
  /** It can leave and come back: the setting allows it, and this seat can. */
  mayRejoin: boolean;
  /** The sound of the meeting is still being kept: leaving would lose that too. */
  soundKept: boolean;
}

export function createDeafWatch(now: () => number) {
  /** Since when nothing was heard, and since when that is certain. */
  let since: number | undefined;
  let certain = 0;
  let toldAt = Number.NEGATIVE_INFINITY;
  let told = false;
  let rejoins = 0;
  return {
    lost(from: number): void {
      if (since !== undefined) return;
      since = from;
      certain = now();
      told = now() - toldAt < DEAF_TOLD_AGAIN_MS;
    },
    restored(): void {
      since = undefined;
    },
    since: () => since,
    /** The next step, once: whoever takes it does it. */
    due({ runs, mayRejoin, soundKept }: DeafFacts): DeafStep | undefined {
      if (since === undefined || now() - certain < DEAF_MEND_MS) return undefined;
      if (runs && mayRejoin) {
        if (rejoins >= DEAF_REJOINS_MAX) return 'give_up';
        rejoins += 1;
        return 'say_and_rejoin';
      }
      if (!told) {
        told = true;
        toldAt = now();
        return 'tell';
      }
      if (mayRejoin && !soundKept && rejoins === 0 && now() - certain >= DEAF_GONE_MS) {
        rejoins += 1;
        return 'rejoin';
      }
      return undefined;
    },
  };
}

/** What the owner reads: which meeting, since when, that nothing is recorded, and what they can do. */
export function deafNotice(
  { kind, since }: { kind: 'cannot_hear' | 'gave_up' | 'not_back'; since: number },
  {
    title,
    timeZone,
    soundKept,
    answersFor,
  }: { title?: string; timeZone: string; soundKept: boolean; answersFor: string },
): string {
  const which = title === undefined || title === '' ? 'the meeting I am in' : `the meeting "${title}"`;
  const at = clockTime(since, timeZone);
  if (kind === 'gave_up') {
    return `I could not hear anyone in ${which} since ${at}. I rejoined twice, then told the people there that ${answersFor} will follow up, and left. Nothing after ${at} is recorded. Please join them, or write to them.`;
  }
  if (kind === 'not_back') {
    return `I could not hear anyone in ${which} since ${at}, left to join again and did not get back in. Nothing after ${at} is recorded. Please take notes yourself, or let me in again from the Meetings page.`;
  }
  const lost = soundKept
    ? 'The sound is still being recorded, but no notes are being written'
    : 'Nothing is being recorded, and no notes are being written';
  return `I cannot hear anyone in ${which} since ${at}. ${lost}. I am trying to fix it and have said nothing in the room. Please take notes yourself, or take me out and send me in again from the Meetings page.`;
}
