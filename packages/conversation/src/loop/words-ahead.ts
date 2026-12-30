// The first sentence of a reply, as soon as the model has written it (PANT-4120). A voice needs most of a second before
// its first sound, and it can use the time in which the rest of the answer is written, checked and changed. What is
// handed on here is unchecked and never said: the channel plays it only when the finished reply begins with these words.
import type { LlmRequest } from '../llm.js';

/** Shorter sentences are taken together with the next one, as a voice speaks them. */
const MIN_CHARS = 12;

/** A full stop after one of these may end no sentence. */
const SHORT = /(?:^|[\s(])(?:dr|mr|mrs|ms|prof|st|vs|e\.g|i\.e|inc|ltd|co|corp|no|\p{L})\.$/iu;

/** The first sentence of `say`, with `MIN_CHARS` at least; undefined until it is there. `whole`: `say` is finished. */
export function firstSentence(say: string, whole: boolean): string | undefined {
  const text = say.trimStart();
  for (const end of text.matchAll(/[.!?…。！？]+(?=\s+\S)/gu)) {
    const first = text.slice(0, end.index + end[0].length);
    if (first.length >= MIN_CHARS && !SHORT.test(first)) return first;
  }
  return whole ? text.trimEnd() || undefined : undefined;
}

/** Tells `tell` once of the first sentence of the answer that is being written, and of nothing after `signal`. */
export function wordsAhead(
  tell: (words: string) => void,
  signal: AbortSignal,
): NonNullable<LlmRequest<unknown>['onPartial']> {
  let told = false;
  return (soFar) => {
    if (told || signal.aborted || typeof soFar.say !== 'string') return;
    const words = firstSentence(soFar.say, Object.keys(soFar).at(-1) !== 'say');
    if (words === undefined) return;
    told = true;
    try {
      tell(words);
    } catch {
      // A head start that fails costs nothing but itself.
    }
  };
}
