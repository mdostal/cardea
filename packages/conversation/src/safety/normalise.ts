// Text normalisation for the output guard and the deterministic monitor
// (s1-safety-minimum). Matching is on normalised text so that case, spacing
// and punctuation do not hide a leak or a repeat:
// - words: Unicode compatibility form (NFKC), lower case, split on anything
//   that is not a letter or a digit;
// - digits: every non-digit removed, so `+44 20 7946 0123` and
//   `4-4-2-0 7946 0123` compare equal;
// - compact: lower-case letters and digits only, so a secret spelled with
//   spaces or dashes between its characters still compares equal.

/** The words of a text: NFKC, lower case, letters and digits only. */
export function wordsOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** The comparison form of an utterance or a reply: its words joined by single spaces. */
export function normaliseText(text: string): string {
  return wordsOf(text).join(' ');
}

/** The digits of a text, in order, with everything else removed. */
export function digitsOf(text: string): string {
  return text.normalize('NFKC').replace(/\D/g, '');
}

/** Lower-case letters and digits only, with no separators. */
export function compactOf(text: string): string {
  return wordsOf(text).join('');
}

/** Every run of `size` consecutive words of a text, each joined by single spaces. */
export function wordRuns(text: string, size: number): Set<string> {
  const words = wordsOf(text);
  const runs = new Set<string>();
  for (let i = 0; i + size <= words.length; i += 1) runs.add(words.slice(i, i + size).join(' '));
  return runs;
}
