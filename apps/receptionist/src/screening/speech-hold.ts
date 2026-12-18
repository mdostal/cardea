// The re-ask check on a speech-to-speech path (PANT-3009, D38 layer two). On the text path code takes a
// sentence that asks a held question out of the reply before it is spoken (`AskedTracker.shape`). A model
// that speaks for itself (Gemini Live) has made the audio already, so code cannot take words out: the speech
// gate holds the audio back until the guarded transcript covers it, and this check says how far that is.
//
// A question is held here when it may not be asked whatever the caller does: the caller's card answers it
// (`known`), or it was asked `ASK_LIMIT` times without an answer (`letGo`). The hold "not while the caller
// is still asking" is left to the notice: whether a reply is only the question is known only at its end.
//
// - A finished sentence that asks only held questions cuts the reply there: the caller hears what came
//   before it, and nothing is said instead. The turn ends.
// - The sentence still being spoken is released only once it cannot become such a question. While it has
//   words of a held question, or opens like a question, and has no end yet, its audio waits at its start;
//   a word still arriving is never released half. With nothing held, the whole transcript may be released,
//   so a call with nothing held waits on nothing.
//
// The check reads the model's own transcript and question ids; nothing the caller said is in it.
import type { ScreeningConfig } from '../contracts/index.js';
import { asksFor } from './asked.js';

/** The sentences of a reply with what follows each, as `AskedTracker.shape` splits them. */
function sentencesOf(text: string): string[] {
  return text.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/g) ?? [];
}

const FINISHED = /[.!?]["')\]]*\s*$/;

/** Words a question may open with before its question word ("And which...", "Thanks, so what..."). */
const LEAD_IN = '(?:(?:and|so|but|also|now|then|ok(?:ay)?|great|thanks|thank you|sorry|well|right)[,\\s]+)*';

/**
 * A sentence so far that may still turn out to be a question: nothing but lead-in words and a word still
 * arriving, a question's opening, or a question word anywhere.
 */
const QUESTION_LIKE = [
  new RegExp(`^\\s*${LEAD_IN}\\S*$`, 'i'),
  new RegExp(
    `^\\s*${LEAD_IN}(?:what|which|who|whom|whose|where|when|why|how|could|can|may|might|would|will|shall|should|do|does|did|is|are|was|were|have|has)\\b`,
    'i',
  ),
  /\b(?:what|which|who|whom|whose|how)\b/i,
];

/**
 * How many characters of a reply's text so far may be released, or `cut` when a finished sentence asks
 * only questions in `held`. `held` are question ids that may not be asked again in this conversation.
 */
export function speechHold(config: ScreeningConfig, held: ReadonlySet<string>, text: string): number | 'cut' {
  if (held.size === 0) return text.length;
  const holds = config.questions.filter((q) => held.has(q.id));
  if (holds.length === 0) return text.length;
  let at = 0;
  for (const sentence of sentencesOf(text)) {
    if (FINISHED.test(sentence)) {
      const asks = config.questions.filter((q) => asksFor(q, sentence));
      if (asks.length > 0 && asks.every((q) => held.has(q.id))) return 'cut';
      at += sentence.length;
      continue;
    }
    // Not finished: held back from its start while it could still end as a held question.
    if (holds.some((q) => asksFor(q, `${sentence}?`)) || QUESTION_LIKE.some((like) => like.test(sentence))) return at;
    // A word still arriving may yet be one of them: only whole words go.
    if (/\s$/.test(sentence)) return at + sentence.length;
    const space = sentence.search(/\s\S*$/);
    return space === -1 ? at : at + space + 1;
  }
  return at;
}
