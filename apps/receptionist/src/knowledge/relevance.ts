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

/**
 * Words people use for the same thing, one group to a line (PANT-3762). A caller rarely says the word an
 * entry was written with: "rates" are prices, "call off" is cancel. English, like the porter tokenizer.
 * A word may stand in more than one group. Kept short on purpose: a loose group brings the wrong entry.
 */
const SAME_THING: readonly (readonly string[])[] = [
  'price pricing cost rate fee charge pay payment quote quoted commission expensive cheap budget much',
  'free charge cost gratis',
  'commission cut percent percentage share fee referral',
  'referral refer introduce introduction send bring',
  'refund money guarantee cancel cancellation back',
  'money payout payouts payment paid pay earn',
  'invoice bill billing receipt',
  'cancel cancellation off reschedule',
  'safe safety secure security data private privacy information protect',
  'signup sign join register registration waitlist waiting access start started begin',
  'accessible accessibility blind reader disability',
  'bar restaurant club venue hall space room place cafe',
  'salon gym shop store restaurant contractor bakery local small',
  'concert show gig party event festival wedding',
  'broken stalled mess stuck fix rescue failing',
  'phone mobile iphone android app',
  'website site web page',
  'owner owns run runs founder behind boss',
  'brand company client customer companies clients customers',
  'city town based located location where address office',
  'open opening hours close closed',
  'soon long fast quick quickly weeks timeline ships',
  'developer engineer engineers programmer developers team staff',
  'chatbot bot ai automation',
  'computer computers technical tech jargon',
  'upfront deposit front advance',
  'fractional interim',
  'advice advisory consulting guidance',
  'sell acquisition merger buyer investor diligence',
  'code source plans ownership own',
  'support help contact email reach',
].map((line) => line.split(' '));

/** A stem without its last silent e, so that "rate" and "rates" are one word. */
const root = (word: string): string => {
  const stemmed = stem(word);
  return stemmed.length > 3 && stemmed.endsWith('e') ? stemmed.slice(0, -1) : stemmed;
};
const rootsOf = (words: string): string[] => [...new Set((words.match(/[\p{L}\p{N}]+/gu) ?? []).map(root))];

const KIN: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const kin = new Map<string, Set<string>>();
  for (const group of SAME_THING) {
    const roots = [...new Set(group.map(root))];
    for (const one of roots) {
      const known = kin.get(one) ?? new Set<string>();
      for (const other of roots) if (other !== one) known.add(other);
      kin.set(one, known);
    }
  }
  return kin;
})();

/** What a word that only means the same is worth, next to the word itself. */
const KIN_WORTH = 0.45;

/** True when the wanted word is there, whole or as the start of a longer one. */
const holds = (roots: ReadonlySet<string>, wanted: string): boolean => {
  if (roots.has(wanted)) return true;
  if (wanted.length < 4) return false;
  for (const one of roots) if (one.startsWith(wanted)) return true;
  return false;
};

/**
 * The entries that answer a question best, best first; entries that match nothing are left out. Unlike
 * `byRelevance` it reads the whole list, so a word that stands in few entries counts for more than one that
 * stands in most of them, and a word that only means the same as the caller's still finds its entry.
 * Entries that say the same thing twice (the same title and body) come back once.
 */
export function bestMatches<T extends { title: string; body: string }>(words: string, entries: readonly T[]): T[] {
  const seen = new Set<string>();
  const read = entries.flatMap((entry, at) => {
    const key = `${entry.title}\n${entry.body}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ entry, at, title: new Set(rootsOf(entry.title)), body: new Set(rootsOf(entry.body)) }];
  });
  /** What finding a word is worth: nearly nothing when most entries hold it. */
  const worths = new Map<string, number>();
  const worthOf = (wanted: string): number => {
    const known = worths.get(wanted);
    if (known !== undefined) return known;
    const having = read.filter(({ title, body }) => holds(title, wanted) || holds(body, wanted)).length;
    const worth = Math.log(1 + (read.length - having + 0.5) / (having + 0.5));
    worths.set(wanted, worth);
    return worth;
  };
  const scoreIn = (one: (typeof read)[number], wanted: string): number =>
    worthOf(wanted) * ((holds(one.title, wanted) ? 2 : 0) + (holds(one.body, wanted) ? 1 : 0));
  const asked = rootsOf(words);
  return read
    .map((one) => {
      let score = 0;
      for (const wanted of asked) {
        let best = scoreIn(one, wanted);
        for (const other of KIN.get(wanted) ?? []) best = Math.max(best, scoreIn(one, other) * KIN_WORTH);
        score += best;
      }
      return { entry: one.entry, at: one.at, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map(({ entry }) => entry);
}
