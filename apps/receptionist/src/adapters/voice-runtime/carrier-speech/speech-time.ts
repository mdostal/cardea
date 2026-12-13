// How long the carrier takes to speak a line. The carrier turns text into speech on its side and
// does not say when it has finished, so the session estimates it, on the slow side: an estimate that
// is too long only lets a silent caller wait a little longer, one that is too short cuts a call off
// while the receptionist is still talking.

/** The time before the first word is heard. */
const LEAD_MS = 1000;
/** A letter at about 12 characters a second; a calm voice manages about 16. */
const CHAR_MS = 85;
/** A digit is a word of its own, and so is a character of these scripts, near enough. */
const SLOW_CHAR_MS = 300;
const SLOW_CHAR = /[\p{N}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** The time, in milliseconds, after which this line has been spoken; 0 for an empty one. */
export function speechMs(line: string): number {
  const text = line.trim();
  if (text === '') return 0;
  const slow = text.match(SLOW_CHAR)?.length ?? 0;
  return LEAD_MS + slow * SLOW_CHAR_MS + (text.length - slow) * CHAR_MS;
}
