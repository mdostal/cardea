// A name the receptionist misheard is not a company (PANT-4170). On a real call "we are not affiliated with ..." named a
// company nobody had spoken of. Nobody needs such a denial, and it can sound like a claim about a real business, so
// code takes it out when the caller never said that name. A denial of a name they did say stays.

const DENIAL =
  /(?<lead>^|[.!?]\s+|,?\s+(?:and|but|so)\s+|,\s+)(?:please note (?:that )?)?(?:we|i|this|our (?:company|team|office))\s*(?:are|am|is|'re|'m|’re|’m)\s*(?:not|n't|in no way)\s+(?:(?:in any way|at all|directly)\s+)?(?:affiliated|associated|connected|linked|related|partnered|part)\s+(?:with|to|of)\s+(?<name>[^.,;!?]+)/giu;

const FILLER = new Set([
  'the',
  'a',
  'an',
  'any',
  'company',
  'called',
  'named',
  'and',
  'or',
  'of',
  'inc',
  'llc',
  'at',
  'all',
]);
const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** `text` without its denials of a tie to a name that is nowhere in what the caller `said`. */
export function withoutInventedTies(text: string, said: readonly string[]): string {
  const theirs = new Set(words(said.join(' ')));
  const out = text.replace(DENIAL, (whole, ...rest) => {
    const { lead = '', name = '' } = rest.at(-1) as Record<string, string>;
    const own = words(name).filter((word) => !FILLER.has(word));
    // Without a capital it names nobody: "not connected to the billing system".
    if (!/\p{Lu}/u.test(name) || own.every((word) => theirs.has(word))) return whole;
    return /^[.!?]/.test(lead) ? lead.slice(0, 1) : '';
  });
  if (out === text) return text;
  // What is left of a removed first sentence is its full stop.
  return out
    .replace(/^[\s.,;!?]+/, '')
    .replace(/([.!?])[.]+/g, '$1')
    .trim();
}
