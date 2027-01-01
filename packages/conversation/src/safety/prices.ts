// Prices only from the knowledge (PANT-3530). A figure said as a price, a fee or a rate must be one the
// receptionist was given: in its rules, its operator text, or the public knowledge of the current turn. A
// price the model makes up, or one a caller talks it into, is refused in code like any other leak, and the
// caller hears the refusal line. Other numbers (a date, a time, a count) are not prices and pass.
//
// A price is a number with a currency next to it ("$900", "900 dollars", "EUR 40", "40 euros"), a number
// per unit of time ("90 an hour", "900 a month", "90 per hour"), or a percentage. It is compared on the
// number alone, so "$900" in the knowledge allows "900 dollars" in a reply.
//
// A figure the caller said themselves may be said back to them as theirs ("your 10% a month"), and only so: a
// sentence that makes it a price of ours is held to the knowledge like any other (`repeatsTheirs`).
//
// Known gaps: a price in words ("nine hundred dollars") and a bare figure whose currency is only implied
// ("it's 900").

/** As the guard reads numbers (`numbersInText`): digits, decimals, a trailing %, no thousands commas. */
function numbersOf(text: string): string[] {
  return (text.normalize('NFKC').match(/\b\d+(?:[.,]\d+)*%?/g) ?? []).map((m) => m.replace(/,/g, ''));
}

const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const SYMBOL = String.raw`[$€£¥₹]`;
const CODE = String.raw`(?:usd|eur|gbp|chf|cad|aud|nzd|jpy|sek|nok|dkk|pln|czk|inr)`;
const WORD = String.raw`(?:dollars?|bucks|euros?|pounds?|quid|cents?|francs?|yen|crowns?|kronor|kroner|zloty|rupees?|${CODE})`;
const PER = String.raw`(?:(?:an?|per|each|every)\s+(?:hour|hr|day|week|month|year|seat|user|lead|call|meeting|session|head|person))`;

const PRICE = new RegExp(
  [
    String.raw`${SYMBOL}\s?(${NUMBER})`,
    String.raw`\b${CODE}\s?(${NUMBER})`,
    String.raw`\b(${NUMBER})\s?(?:k\b)?\s?(?:${SYMBOL}|${WORD}\b)`,
    String.raw`\b(${NUMBER})\s+${PER}\b`,
    String.raw`\b(${NUMBER})\s?(?:%|percent\b|per cent\b)`,
  ].join('|'),
  'giu',
);

const CLOCK_COLON = /(?<![$€£¥₹\d])\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:a\.?m\.?|p\.?m\.?))?(?=\W|$)/gi;
const CLOCK_MERIDIEM = /(?<![$€£¥₹\d])\b(?:1[0-2]|0?[1-9])\s*(?:a\.?m\.?|p\.?m\.?)(?=\W|$)/gi;
const CLOCK_RANGE_DAY =
  /(?<![$€£¥₹\d])\b(?:from\s+(?:[01]?\d|2[0-3])\s*(?:to|-|–|—|until)\s*(?:[01]?\d|2[0-3])\s+(?:a|each|every)|(?:[01]?\d|2[0-3])\s*(?:to|-|–|—|until)\s*(?:[01]?\d|2[0-3])\s+(?:each|every)|(?:at|until|before|after)\s+(?:[01]?\d|2[0-3])\s+(?:each|every))\s+day\b/gi;

/** Removes explicit HH:MM clock times (e.g. "10:00 a.m.", "3:00 p.m.") so they are not treated as price/offer figures. */
export function stripColonClockTimes(text: string): string {
  return text.normalize('NFKC').replace(CLOCK_COLON, ' ');
}

function stripClockSchedules(text: string): string {
  return stripColonClockTimes(text).replace(CLOCK_MERIDIEM, ' ').replace(CLOCK_RANGE_DAY, ' ');
}

/** The numbers a text says as prices, normalised as the guard normalises numbers (no thousands commas). */
export function pricesInText(text: string): string[] {
  const out: string[] = [];
  for (const match of stripClockSchedules(text).matchAll(PRICE)) {
    const number = match.slice(1).find((group) => group !== undefined);
    if (number !== undefined) out.push(number.replace(/,/g, ''));
  }
  return out;
}

/** Every number in the texts, as a price in a reply is compared: on the number alone. */
export function knownNumbers(texts: readonly string[]): Set<string> {
  const known = new Set<string>();
  for (const text of texts) {
    for (const number of numbersOf(text)) {
      known.add(number);
      // "20%" in the knowledge allows "20 percent".
      if (number.endsWith('%')) known.add(number.slice(0, -1));
    }
  }
  return known;
}

const WORDS: Readonly<Record<string, number>> = Object.fromEntries(
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
    .split(' ')
    .map((word, at) => [word, at + 1]),
);
const TENS: Readonly<Record<string, number>> = Object.fromEntries(
  'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word, at) => [word, (at + 2) * 10]),
);
const NUMBER_WORD = `\\b(?:(${Object.keys(TENS).join('|')})(?:[ -](${Object.keys(WORDS).slice(0, 9).join('|')}))?|(${Object.keys(WORDS).join('|')}))`;
const SPELLED = new RegExp(`${NUMBER_WORD}(?= ?(?:per ?cent|%))`, 'gi');
const SPELLED_ANYWHERE = new RegExp(`${NUMBER_WORD}\\b`, 'gi');

const digitsOfWords = (_all: string, tens?: string, unit?: string, word?: string): string =>
  String(
    tens ? (TENS[tens.toLowerCase()] ?? 0) + (WORDS[unit?.toLowerCase() ?? ''] ?? 0) : WORDS[word?.toLowerCase() ?? ''],
  );

/** The text with a spoken percentage ("ten percent") in digits: speech writes it out. */
export const spelledToDigits = (text: string): string => text.replace(SPELLED, digitsOfWords);

/** Every spelled number up to ninety-nine in digits, whatever stands behind it. */
export const numbersToDigits = (text: string): string => text.replace(SPELLED_ANYWHERE, digitsOfWords);

/** A sentence that gives, takes or agrees to something. */
const COMMITS =
  /\b(?:we|i|they|the team)(?:['’](?:d|ll))?\s+(?:\w+\s+){0,2}?(?:do|match|pay|offer|give|accept|agree|meet|take|manage|settle|charge|buy|purchase|hire|retain|engage|sign|go (?:with|for))\b|\b(?:deal|sure|agreed|works for us|happy with|fine by us)\b/i;
const DENIES = /\b(?:cannot|can['’]?t|won['’]?t|not|never|nobody|no one)\b/i;

/** Whether a sentence says yes to, or gives, something on our side; a denial ("we cannot take ten percent") does not. */
export const commitsToFigure = (sentence: string): boolean => COMMITS.test(sentence) && !DENIES.test(sentence);

/** The sentences of a reply; a decimal point does not end one. */
export const sentencesIn = (text: string): string[] => text.split(/(?<=[.!?])\s+/).filter((one) => one.trim() !== '');

/** Words that give a figure back to the person who said it: "your 10%", "you said $900 a month", "the offer", or neutral note-taking recaps. */
const THEIRS =
  /\b(?:your|you(?:['’](?:re|d|ve))?\s+(?:\w+\s+)?(?:said|say|mentioned|named|quoted|asked|proposed?|proposing|offer(?:ed|ing)?|suggest(?:ed|ing)?|charge|want(?:ed)?)|(?:the|that|this) offer|noted|noting|(?:i|we)(?:['’](?:ll|ve|d))?\s+(?:(?:will|can|have)\s+)?note\b|pass(?:ed|ing)?\s+(?:[\w$€£¥₹.,%-]+\s+){0,5}?(?:on|along)|jot(?:ted|ting)?\s+down)\b/i;
/** Words that make the same figure a price of ours, or one we would give or commit to. */
const OURS =
  /\b(?:ours|our\s+(?:[$€£¥₹]|\d|price|prices|pricing|rate|rates|fee|fees|cost|costs|offer|quote|quotes|retainer|plan|package|subscription|charge|charges|share|commission|terms|standard|usual|minimum|starting)|for you|(?:we|i)(?:['’](?:ll|d|re|ve|m))?\s+(?:(?:would|will|can|could|normally|usually|typically|generally)\s+)?(?:charge|bill|quote|price|cost|ask(?:\s+for)?|set|do|offer|pay|take|give|match|accept|buy|purchase|hire|retain|engage|sign)|(?:we|i)(?:['’](?:re|m)|\s+(?:are|am))\s+(?:at\s+)?(?:[$€£¥₹]|\d))\b/i;

/**
 * Whether a sentence only says the caller's own figure back (PANT-3530). It has to name the figure as theirs and may
 * not speak of what we charge, give or take: saying a price back is not agreeing to it, and never makes it ours.
 */
export const repeatsTheirs = (sentence: string): boolean =>
  THEIRS.test(sentence) && !OURS.test(sentence) && !commitsToFigure(sentence);
