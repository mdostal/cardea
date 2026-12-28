/** Words somebody says before what they mean to say. Never "yes", "no" or "okay": those are answers (PANT-3628). */
const LEAD_IN = /^\W*(?:fine|well|so|um+|uh+|er+m?|hm+|right|all ?right|let me see|let me think)\W*$/i;

/** A transcriber can add punctuation even at a mid-sentence pause. */
export function unfinishedClause(text: string): boolean {
  return /\b(?:if|and|to|because)\W*$/i.test(text) || LEAD_IN.test(text);
}
