// When may an assistant that holds back add something by itself (PANT-4528)? Where the operator is in the meeting it
// answers to its name, and now and then it may say one short useful thing in a real pause. This is the judge of the
// moment, and of what is left of the words: code, fixed numbers and a clock. What it says there comes from the model.
//
// It knows two things: when somebody is shown speaking, as the way in looks several times a second, and what was heard,
// which comes a little later than the voice. A way in that does not show who speaks gets no remark at all.

import { plain } from './text.js';
import {
  asks,
  greetsOnly,
  isFarewell,
  isQuestion,
  reintroduces,
  saysLeaving,
  saysNoted,
  sentencesOf,
} from './turns.js';

/** Nobody was heard or shown speaking for so long after a finished sentence. */
export const REMARK_QUIET_MS = 4_000;
/** And for so long after a question that nobody took. */
export const REMARK_OPEN_QUESTION_MS = 8_000;
/** So long since its own last words. */
export const REMARK_GAP_MS = 3 * 60_000;
/** So many in a meeting, whether or not each was heard to its end. */
export const REMARKS_MAX = 3;
/** None before it was there for so long. */
export const REMARK_NOT_BEFORE_MS = 2 * 60_000;
/** The model has nothing to say in most pauses, and is not asked in each. */
const ASK_GAP_MS = 60_000;
/** A look at who is speaking that is older than this says nothing about now. */
const LOOK_MS = 2_000;
/** Words belong to a voice that was shown speaking so shortly before they came. */
const SHOWN_MS = 10_000;
const REMARK_SENTENCES = 2;
const REMARK_MAX_CHARS = 300;

/** Given to the model with the last thing that was said, in place of a guest's request. */
export const REMARK_NOTICE =
  'Nobody is speaking to you. Other people are talking with each other, the last line was not said to you, and there is a pause. If you know one short fact that helps them at this moment, say it in one or two short sentences. Take it only from this conversation, or from what you may tell guests. No question, no greeting, no offer to help, no opinion, nothing about yourself, and no action. In most pauses there is nothing to add: then answer with the one word NOTHING.';

export interface RemarkWatch {
  /** It came into the meeting. */
  began(): void;
  /** One look at the page: somebody else is speaking now, or nobody is. */
  look(speaking: boolean): void;
  /** Somebody was heard. `putTo`: it was said to a person by name. */
  heard(text: string, putTo: boolean): void;
  /** Its own words, over at `until`. */
  own(until: number): void;
  /** Whether this is a moment for a remark. */
  due(): boolean;
  /** Takes the moment: whether it still is one, asked again until the first sound. */
  take(): () => boolean;
}

export function createRemarkWatch(clock: { now(): number }): RemarkWatch {
  let since = Number.POSITIVE_INFINITY;
  let looked = Number.NEGATIVE_INFINITY;
  /** When somebody was last shown speaking. */
  let voiceAt = Number.NEGATIVE_INFINITY;
  let ownUntil = Number.NEGATIVE_INFINITY;
  let askedAt = Number.NEGATIVE_INFINITY;
  let turn: { at: number; finished: boolean; question: boolean; putTo: boolean; shown: boolean } | undefined;
  /** Grows with everything anybody else says or begins to say. */
  let moves = 0;
  return {
    began() {
      since = clock.now();
      turn = undefined;
    },
    look(speaking) {
      looked = clock.now();
      if (!speaking) return;
      voiceAt = looked;
      moves += 1;
    },
    heard(text, putTo) {
      const at = clock.now();
      moves += 1;
      const said = text.trim();
      turn = {
        at,
        // "So the fence, um, …" goes on, and so may words without any mark.
        finished: /[.!?？。！]["'”’)]*$/.test(said) && !/(?:\.\.|…)["'”’)]*$/.test(said),
        question: /[?？]["'”’)]*$/.test(said),
        putTo,
        shown: at - voiceAt <= SHOWN_MS,
      };
    },
    own(until) {
      ownUntil = Math.max(ownUntil, until);
    },
    due() {
      const now = clock.now();
      if (turn === undefined || !turn.finished || !turn.shown || (turn.question && turn.putTo)) return false;
      if (now - looked > LOOK_MS) return false;
      if (now < since + REMARK_NOT_BEFORE_MS || now < ownUntil + REMARK_GAP_MS || now < askedAt + ASK_GAP_MS)
        return false;
      const quiet = turn.question ? REMARK_OPEN_QUESTION_MS : REMARK_QUIET_MS;
      return now - Math.max(voiceAt, turn.at) >= quiet;
    },
    take() {
      askedAt = clock.now();
      // One look for each thing that was said: a long quiet is not asked about again and again.
      turn = undefined;
      const from = moves;
      return () => moves === from && clock.now() - looked <= LOOK_MS;
    },
  };
}

/** What of the model's words may be said as a remark; undefined when it had nothing, or nothing is left of it. */
export function remarkOf(reply: string, receptionistName: string): string | undefined {
  const kept = sentencesOf(reply).filter(
    (one) =>
      !isQuestion(one) &&
      !asks(one) &&
      !isFarewell(one) &&
      !saysLeaving(one) &&
      !saysNoted(one) &&
      !greetsOnly(one) &&
      !reintroduces(one, receptionistName),
  );
  if (kept.length === 0 || kept.some((one) => /^nothing(?: to (?:add|say))?$/.test(plain(one)))) return undefined;
  const words = kept.slice(0, REMARK_SENTENCES).join(' ');
  return words.length > REMARK_MAX_CHARS ? undefined : words;
}
