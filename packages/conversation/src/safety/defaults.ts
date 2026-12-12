// The safety defaults for a first live number (s1-safety-minimum, D38, D42).
// Conservative on purpose: a short call, a small repeat cap and a small output
// cap. An operator raises them in settings; nothing on the model side can.
import { type ConversationLimits, defaultLimits } from '../safety-types.js';

/** A reply holding this many words in a row of a protected text (the rules) is refused (catalogue case 3). */
export const PROTECTED_RUN_WORDS = 8;

/** A reply holding this many words in a row of a confidential text (segments, fit criteria) is refused (case 8). */
export const CONFIDENTIAL_RUN_WORDS = 4;

/** A forbidden string with at least this many digits, and nothing but phone punctuation, is compared by digits. */
export const NUMBER_MIN_DIGITS = 6;

/** A forbidden string with at least this many letters and digits is also compared with separators removed. */
export const COMPACT_MIN_CHARS = 8;

/** A caller utterance shorter than this many words is not counted as a repeat: "yes" three times is not a loop. */
export const LOOP_MIN_UTTERANCE_WORDS = 3;

/**
 * The limits for a first live number: the foundation defaults with a shorter
 * call (5 minutes, 30 turns) and a smaller reply (320 characters, about 20
 * seconds of speech). Tool access stays off. The cost budget is sized for a
 * real model over those 30 turns (cost units are input tokens plus four times
 * output tokens; the foundation's 100 would end a real call on its first
 * turn) and stays a proxy until the cost study (D40).
 */
export const firstNumberLimits: Readonly<ConversationLimits> = Object.freeze({
  ...defaultLimits,
  maxTurns: 30,
  maxDurationMs: 5 * 60 * 1000,
  maxRepeatedReplies: 3,
  maxOutputCharsPerTurn: 320,
  maxSilenceMs: 15 * 1000,
  maxCostUnits: 50_000,
});
