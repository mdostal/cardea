// The answer to "your name?" is the name (PANT-4142). A model took an unusual one for small talk, kept nothing and
// left the caller without a question. So code reads the answer itself: a short answer given right after the
// question is the name, as it was said, however odd. It is never judged. Only an answer with no name in it (a sound,
// a "yes", a question, a whole sentence) is left alone, and then the question may be asked once more.
import { answersQuestion } from './answer-shape.js';

/** What people say before a name. */
const LEAD_IN =
  /^(?:(?:hi|hello|hey|yes|yeah|yep|sure|okay|ok|well|oh|um+|uh+|er+|so|and|of course|again|there|good (?:morning|afternoon|evening))[\s,.!]+)*(?:(?:my (?:full |first )?name(?:'s| is)|the name(?:'s| is)|name(?:'s| is)|it(?:'s| is)|this is|i(?:'m| am)|(?:you can |just |they |people |everyone )*calls? me|i go by|speaking with|you're speaking (?:to|with))\s+)?/i;

/** What may follow a name in the same breath. */
const AFTER = /[,\s]+(?:from|with|at|and i|i'?m|i am|calling|here|speaking|by the way|please|thanks|thank you)\b.*$/i;

/** Sounds and small answers: nobody's name was heard. */
const FILLER = new Set(
  'yes yeah yep no nope sure ok okay what huh hello hi hey um umm uh uhh hm hmm er ah oh well sorry pardon thanks thank you please right correct inaudible unintelligible noise silence music'.split(
    ' ',
  ),
);

/** Words of a sentence, not of a name. */
const SENTENCE = new Set(
  "me us you your my somebody someone anybody anyone everybody there want wants need needs calling looking trying about because can't could would should don't didn't won't isn't not rather prefer why who when where how is are was were do does did have has had tell give ask talk speak hold wait moment second minute already just that's what's it's there's".split(
    ' ',
  ),
);

/** Words that begin a request. */
const REQUEST =
  /^(?:please|buy|sell|book|help|repeat|say|ignore|put|connect|transfer|leave|forward|stop|send|let|get|just|again|spell|keypad)\b/i;

/** Openers of a sentence that no name begins with. */
const PRONOUN = /^(?:i|he|she|we|they|it|you|that|there|this|if|the|a|an|to|for|in|on|of)\b/i;

const NAME_MAX_WORDS = 5;

const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’.-]*/gu) ?? [];

/** Whether an answer holds no words that say anything: the sound was not heard. */
export const notHeard = (answer: string): boolean =>
  wordsOf(answer).every((word) => FILLER.has(word.toLowerCase().replace(/\.$/, '')));

/** The most words after a name that still leave the answer an answer to that one question ("from Example Signs"). */
const AFTER_MAX_WORDS = 6;

/**
 * The name in an answer to the name question, as it was said; undefined when the answer holds none. `alone`: the
 * answer says who they are and nothing else, so nothing else in it is left to reply to.
 */
export function spokenName(answer: string): { name: string; alone: boolean } | undefined {
  if (/[?:]/.test(answer) || notHeard(answer)) return undefined;
  const whole = answer.replace(/’/g, "'").trim().replace(LEAD_IN, '');
  const said = whole.replace(AFTER, '');
  const words = wordsOf(said).map((word) => word.replace(/[.-]+$/, (end) => (/^\p{L}\.$/u.test(word) ? end : '')));
  if (words.length === 0 || words.length > NAME_MAX_WORDS) return undefined;
  if (words.length > 1 && (PRONOUN.test(said) || REQUEST.test(words.join(' ')))) return undefined;
  if (words.some((word) => SENTENCE.has(word.toLowerCase())) || notHeard(said)) return undefined;
  const name = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  if (!answersQuestion('name', name)) return undefined;
  const rest = whole.slice(said.length);
  return { name, alone: wordsOf(rest).length <= AFTER_MAX_WORDS && !/[.!]\s+\S/.test(rest) };
}
