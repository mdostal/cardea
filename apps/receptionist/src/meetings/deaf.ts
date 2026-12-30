// What it does once it is certain that nothing said in a meeting reaches it (PANT-4301). Pure: times and facts in,
// the next step out; the runner takes it.
//
// - Listening, or taking part: nothing in the room, ever. The way in mends itself quietly first; still deaf after
//   that the owner is told once, and when listening is really gone it leaves and comes back once without a word.
// - Running the meeting: it says so, leaves, comes back and goes on; twice at most. Then it says that it cannot go
//   on, leaves, and the owner is told. Ten good minutes later the count begins anew, up to a most for the meeting.
// Silence never comes here: `hearing.ts` only calls it deaf when somebody speaks unheard, or nothing could be heard.
// Nor does sound alone in which no word was found: that is shown to the owner, and nothing is done about it.

import { clockTime } from './cover/ask.js';

/** How long the way in may mend itself before anybody is told, counted from when it was certain. */
export const DEAF_MEND_MS = 15_000;
/** Listening is really gone: only then may a leave and a return be seen while other people talk. */
export const DEAF_GONE_MS = 60_000;
/** How often it rejoins a meeting it runs, for one failure. */
export const DEAF_REJOINS_MAX = 2;
/**
 * The owner is told once for one stretch. A new stretch is told again when it had really heard in between for so long,
 * or as soon as so much time has passed since the last notice.
 */
export const DEAF_HEARD_MS = 2 * 60_000;
export const DEAF_TOLD_AGAIN_MS = 10 * 60_000;
/** After so long of hearing well, an earlier rejoin counts no more; but never more rejoins than this in one meeting. */
export const DEAF_GOOD_MS = 10 * 60_000;
export const DEAF_REJOINS_TOTAL = 6;
/** The captions are on and stayed empty so long with several people there: the owner is told once, as a maybe. */
export const NO_WORDS_MS = 10 * 60_000;

export type DeafStep = 'tell' | 'rejoin' | 'say_and_rejoin' | 'give_up';

export interface DeafFacts {
  /** It runs the meeting, and may say so. */
  runs: boolean;
  /** It can leave and come back: the setting allows it, and this seat can. */
  mayRejoin: boolean;
  /** The sound of the meeting is still being kept: leaving would lose that too. */
  soundKept: boolean;
  /** Words are being lost now; false when the room has been quiet since it was certain. */
  losing: boolean;
  /** The captions themselves are gone. Without it, all there is to go by is who the page shows speaking. */
  captionsGone: boolean;
  /** `meetings.deaf_notice_seconds`, in ms: how long it hears nobody, at the least, before it says so in the room. */
  sayAfterMs: number;
}

export function createDeafWatch(now: () => number) {
  /** Since when nothing was heard, and since when that is certain. */
  let since: number | undefined;
  let certain = 0;
  let toldAt = Number.NEGATIVE_INFINITY;
  /** The owner knows of this stretch; and whether they may hear of it before the ten minutes are over. */
  let told = false;
  let recovered = true;
  /** Since when it has heard again: somebody's words, or the captions back. Coming back in proves nothing by itself. */
  let heardSince: number | undefined;
  let rejoins = 0;
  let total = 0;
  const heard = (): void => {
    if (since === undefined) heardSince ??= now();
  };
  return {
    lost(from: number): void {
      if (since !== undefined) return;
      since = from;
      certain = now();
      // Not a word since it came back: this is still the stretch it left for.
      if (heardSince === undefined) return;
      const good = from - heardSince;
      heardSince = undefined;
      told = false;
      recovered = good >= DEAF_HEARD_MS;
      if (good >= DEAF_GOOD_MS) rejoins = 0;
    },
    /** Somebody was heard. */
    heard,
    restored(): void {
      since = undefined;
      heard();
    },
    /** It came in again: whether it hears there is not known yet. */
    cameIn(): void {
      since = undefined;
      heardSince = undefined;
    },
    /** Nobody else is there: nothing is lost meanwhile, and the time to mend itself begins with whoever comes. */
    alone(): void {
      if (since === undefined) return;
      since = now();
      certain = now();
    },
    since: () => since,
    /** The next step, once: whoever takes it does it. */
    due({ runs, mayRejoin, soundKept, losing, captionsGone, sayAfterMs }: DeafFacts): DeafStep | undefined {
      if (since === undefined || !losing || now() - certain < DEAF_MEND_MS) return undefined;
      // It gives up a sound that is being kept only for captions that are gone, not for a tile that shows speech.
      if (runs && mayRejoin && (captionsGone || !soundKept)) {
        if (now() - since < sayAfterMs) return undefined;
        if (rejoins >= DEAF_REJOINS_MAX || total >= DEAF_REJOINS_TOTAL) return 'give_up';
        rejoins += 1;
        total += 1;
        return 'say_and_rejoin';
      }
      if (!told && (recovered || now() - toldAt >= DEAF_TOLD_AGAIN_MS)) {
        told = true;
        toldAt = now();
        return 'tell';
      }
      if (mayRejoin && !soundKept && rejoins === 0 && total < DEAF_REJOINS_TOTAL && now() - certain >= DEAF_GONE_MS) {
        rejoins += 1;
        total += 1;
        return 'rejoin';
      }
      return undefined;
    },
  };
}

/** What the owner reads: which meeting, since when, that nothing is recorded, and what they can do. */
export function deafNotice(
  { kind, since }: { kind: 'cannot_hear' | 'gave_up' | 'not_back' | 'no_words'; since: number },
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
    return `I could not hear anyone in ${which} since ${at}. Joining again did not help, so I told the people there that ${answersFor} will follow up, and left. Nothing after ${at} is recorded. Please join them, or write to them.`;
  }
  if (kind === 'not_back') {
    return `I could not hear anyone in ${which} since ${at}, left to join again and did not get back in. Nothing after ${at} is recorded. Please take notes yourself, or let me in again from the Meetings page.`;
  }
  if (kind === 'no_words') {
    return `I have not seen one word from anybody in ${which} since ${at}, with several people there. If they are just quiet, all is well. If they are talking, I miss it: please take notes yourself, or take me out and send me in again from the Meetings page. I have said nothing in the room.`;
  }
  const lost = soundKept
    ? 'The sound is still being recorded, but no notes are being written'
    : 'Nothing is being recorded, and no notes are being written';
  return `I cannot hear anyone in ${which} since ${at}. ${lost}. I am trying to fix it and have said nothing in the room. Please take notes yourself, or take me out and send me in again from the Meetings page.`;
}
