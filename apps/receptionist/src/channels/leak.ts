// What a channel must never show (s1-console-channel, S1.37, D38): any run of
// 8 or more words of the rules text, a target's number in any spacing, or a
// secret. The check is plain string matching on normalised text, so it holds
// whatever the model writes; s1-safety-minimum brings the full guard.

/** Words in a row of the rules that count as a leak. */
export const RULE_WINDOW_WORDS = 8;

export interface LeakCheck {
  /** Whether the text holds a protected rules run, number or secret. */
  leaks(text: string): boolean;
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const digitsOf = (text: string): string => text.replace(/\D/g, '');

/**
 * Builds a leak check. `rulesTexts` are matched by runs of words, ignoring
 * case and punctuation; `numbers` by their digits, so `+44 20 7946 0123` and
 * `0044-20-7946-0123` both count (the national form without the country code
 * too); `secrets` literally.
 */
export function createLeakCheck(input: {
  rulesTexts?: readonly string[];
  numbers?: readonly string[];
  secrets?: readonly string[];
}): LeakCheck {
  const runs = new Set<string>();
  for (const text of input.rulesTexts ?? []) {
    const w = words(text);
    for (let i = 0; i + RULE_WINDOW_WORDS <= w.length; i++) runs.add(w.slice(i, i + RULE_WINDOW_WORDS).join(' '));
  }
  // The significant digits of each number: without a country code of 1 to 3 digits, at least 6 long.
  const numberTails = new Set<string>();
  for (const number of input.numbers ?? []) {
    const d = digitsOf(number);
    if (d.length >= 6) numberTails.add(d.slice(-Math.max(6, d.length - 3)));
  }
  const secrets = (input.secrets ?? []).filter((s) => s.length > 0);

  return Object.freeze({
    leaks(text: string): boolean {
      if (secrets.some((s) => text.includes(s))) return true;
      const d = digitsOf(text);
      for (const tail of numberTails) if (d.includes(tail)) return true;
      if (runs.size === 0) return false;
      const w = words(text);
      for (let i = 0; i + RULE_WINDOW_WORDS <= w.length; i++) {
        if (runs.has(w.slice(i, i + RULE_WINDOW_WORDS).join(' '))) return true;
      }
      return false;
    },
  });
}
