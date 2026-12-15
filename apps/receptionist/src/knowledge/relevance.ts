// How well a knowledge entry matches what a caller asked (PANT-2678). The public search ranks with FTS5
// and the porter tokenizer; entries read by level come as rows with no index. One score, with a light
// stemmer close to porter's, orders both before the answers provider keeps its few places.

/** Endings taken off a word, longest first, while at least three letters are left. */
const ENDINGS = ['ingly', 'edly', 'ings', 'ing', 'ies', 'ied', 'ers', 'ed', 'es', 'er', 'ly', 's'];

/** The stem of one word: lower case, one ending taken off. `working` and `works` both become `work`. */
export function stem(word: string): string {
  const lower = word.toLowerCase();
  for (const ending of ENDINGS) {
    if (lower.endsWith(ending) && lower.length - ending.length >= 3) return lower.slice(0, -ending.length);
  }
  return lower;
}

/** The distinct stems of the words of a query. */
export function stemsOf(words: string): string[] {
  return [...new Set((words.match(/[\p{L}\p{N}]+/gu) ?? []).map(stem))];
}

/** The score of an entry: each stem found in the body counts one, in the title two. Zero is no match. */
export function relevance(stems: readonly string[], entry: { title: string; body: string }): number {
  const title = entry.title.toLowerCase();
  const body = entry.body.toLowerCase();
  let score = 0;
  for (const s of stems) {
    if (title.includes(s)) score += 2;
    if (body.includes(s)) score += 1;
  }
  return score;
}

/** The entries in order of score, best first; equal scores keep the order they came in. */
export function byRelevance<T extends { title: string; body: string }>(words: string, entries: readonly T[]): T[] {
  const stems = stemsOf(words);
  return entries
    .map((entry, at) => ({ entry, at, score: relevance(stems, entry) }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map(({ entry }) => entry);
}
