/** A transcriber can add punctuation even at a mid-sentence pause. */
export function unfinishedClause(text: string): boolean {
  return /\b(?:if|and|to|because)\W*$/i.test(text);
}
