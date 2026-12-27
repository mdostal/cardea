// What was said in a meeting, made comparable for the fixed phrases and the receptionist's name. Text from
// outside: it is only ever compared here.

/** Only this much of one utterance is read. */
export const READ_MAX_CHARS = 2000;

/** Lower case, accents and apostrophes dropped, everything that is not a letter or a digit one space. */
export function plain(text: string): string {
  return text
    .slice(0, READ_MAX_CHARS)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The utterance as the parts between its punctuation marks, each plain, empty ones left out. */
export function clauses(text: string): string[] {
  return text
    .slice(0, READ_MAX_CHARS)
    .split(/[.,;:!?\n]+/)
    .map(plain)
    .filter((part) => part !== "");
}

/** True when `words` holds `phrase` as whole words. */
export function holds(words: string, phrase: string): boolean {
  return phrase !== "" && ` ${words} `.includes(` ${phrase} `);
}
