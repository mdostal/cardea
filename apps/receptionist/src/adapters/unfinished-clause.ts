/** Words somebody says before what they mean to say. Never "yes", "no" or "okay": those are answers (PANT-3628). */
const LEAD_IN = /^\W*(?:fine|well|so|um+|uh+|er+m?|hm+|right|all ?right|let me see|let me think)\W*$/i;
/**
 * Words nobody ends a sentence on: a conjunction, preposition, article or filler before a pause means more is coming
 * (PANT-4924).
 */
const TRAILING =
  /\b(?:if|and|to|because|but|or|so|that|which|with|for|of|in|on|from|about|the|a|an|my|our|um+|uh+|er+m?|like|you know|i mean)\W*$/i;

/** A transcriber can add punctuation even at a mid-sentence pause. */
export function unfinishedClause(text: string): boolean {
  return TRAILING.test(text) || LEAD_IN.test(text);
}
