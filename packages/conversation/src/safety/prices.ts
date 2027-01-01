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

const CLOCK_COLON = new RegExp(
  String.raw`(?<![$€£¥₹\d])\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:a\.?m\.?|p\.?m\.?))?(?!\s*(?:${SYMBOL}|${WORD}\b))(?=\W|$)`,
  'gi',
);
const CLOCK_MERIDIEM = /(?<![$€£¥₹\d])\b(?:1[0-2]|0?[1-9])\s*(?:a\.?m\.?|p\.?m\.?)(?=\W|$)/gi;
const CLOCK_RANGE_DAY =
  /\b(?:(?:from\s+)?(?:[01]?\d|2[0-3])\s*(?:to|-|–|—|until)\s*(?:[01]?\d|2[0-3])|(?:at|until|before|after)\s+(?:[01]?\d|2[0-3]))\s+(?:each|every)\s+day\b/gi;
const PRICE_PREFIX = new RegExp(
  String.raw`(?:${SYMBOL}\s*|\b${CODE}\s*|\b(?:charg(?:e|es|ed|ing)|cost(?:s|ing)?|pay(?:s|ing|ment)?|bill(?:s|ing)?|quot(?:e|es|ed|ing)|fee|fees|rate|rates|price|prices|pricing)\s+(?:(?:is|are|was|starts?\s+at|you|them)\s+)?(?:(?:from|about|around|between)\s+)?)$`,
  'i',
);

/** Removes explicit HH:MM clock times (e.g. "10:00 a.m.", "3:00 p.m.") so they are not treated as price/offer figures. */
export function stripColonClockTimes(text: string): string {
  return text.normalize('NFKC').replace(CLOCK_COLON, ' ');
}

function stripClockSchedules(text: string): string {
  return stripColonClockTimes(text)
    .replace(CLOCK_MERIDIEM, ' ')
    .replace(CLOCK_RANGE_DAY, (match, offset: number, whole: string) =>
      PRICE_PREFIX.test(whole.slice(0, offset)) ? match : ' ',
    );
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
  /\b(?:we|i|they|the team|our\s+(?:team|company|studio|agency|firm|office|staff))(?:['’](?:d|ll|re|ve|m))?\s+(?:(?:would|will|can|could|are|am|be|definitely|certainly|gladly|happy\s+to|be\s+happy\s+to|going\s+to|ready\s+to|normally|usually)\s+){0,3}?(?:do|match|pay(?:s|ing)?|offer(?:s|ing)?|give|accept(?:s|ing)?|agree(?:s|ing)?|approv(?:e|es|ing)|commit(?:s|ting)?\s+to|good\s+with|meet|take|manage|settle|charg(?:e|es|ing)|bill(?:s|ing)?|buy(?:s|ing)?|purchas(?:e|es|ing)|hir(?:e|es|ing)|retain(?:s|ing)?|engag(?:e|es|ing)|sign(?:s|ing)?|go\s+(?:with|for))\b|\b(?:deal|sure|agreed|works for us|happy with|fine by us)\b/gi;
const DENIES = /\b(?:cannot|can['’]?t|won['’]?t|not|never|nobody|no one)\b/i;
const COMMIT_CLAUSE_BREAK = /[,;—–-]|\b(?:but|however|though|although|so|and|yet)\b/i;
const BENIGN_NO_PROBLEM = /\b(?:no|not\s+a)\s+(?:problem|worries|trouble|issue|doubt|question)\b/gi;

/** Whether a sentence says yes to, or gives, something on our side; a denial in the same clause ("we cannot take ten percent") does not. */
export const commitsToFigure = (sentence: string): boolean => {
  for (const match of sentence.matchAll(COMMITS)) {
    const clause = sentence.slice(0, match.index).split(COMMIT_CLAUSE_BREAK).pop()?.replace(BENIGN_NO_PROBLEM, ' ');
    if (!DENIES.test(clause ?? '')) return true;
  }
  return false;
};

/** The sentences of a reply; a decimal point does not end one. */
export const sentencesIn = (text: string): string[] => text.split(/(?<=[.!?])\s+/).filter((one) => one.trim() !== '');

/** Words that explicitly attribute a figure to the caller: "your 10%", "you said $900 a month", "the offer". */
const THEIRS_ATTRIBUTED =
  /\b(?:your|you(?:['’](?:re|d|ve))?\s+(?:\w+\s+)?(?:said|say|mentioned|named|quoted|asked|proposed?|proposing|offer(?:ed|ing)?|suggest(?:ed|ing)?|charge|want(?:ed)?)|(?:the|that|this) offer)\b/i;
/** Neutral note-taking / pass-along recaps. */
const THEIRS_NOTE =
  /\b(?:noted|noting|(?:i|we)(?:['’](?:ll|ve|d))?\s+(?:(?:will|would|can|have)\s+)?(?:note|pass(?:ed|ing)?|jot(?:ted|ting)?\s+down))\b/i;
/** Harmless recipient-of-note idioms, ONLY when directly tied to pass-along / share / note-your phrasing. */
const PASS_RECIPIENT_IDIOM = /\b((?:along|on)\s+to)\s+our\s+(?:team|staff|company|studio|office)\b/gi;
const SHARE_RECIPIENT_IDIOM =
  /\b(share\s+(?:it|that|this|your(?:\s+(?!our\b|we\b)[\w$€£¥₹.,%-]+){0,5})\s+with)\s+our\s+(?:team|staff|company|studio|office)\b/gi;
const NOTE_FOR_RECIPIENT_IDIOM =
  /\b((?:note|noted|noting)\s+(?:it|that|this|your(?:\s+(?!our\b|we\b)[\w$€£¥₹.,%-]+){0,5})\s+for)\s+our\s+(?:team|staff|company|studio|office)\b/gi;
/** Incomplete streaming tails ending right at "our " before "team." arrives (only tolerated while streaming, never at finish()). */
const PARTIAL_PASS_RECIPIENT = /\b((?:along|on)\s+to)\s+our\s*$/i;
const PARTIAL_SHARE_RECIPIENT =
  /\b(share\s+(?:it|that|this|your(?:\s+(?!our\b|we\b)[\w$€£¥₹.,%-]+){0,5})\s+with)\s+our\s*$/i;
const PARTIAL_NOTE_RECIPIENT =
  /\b((?:note|noted|noting)\s+(?:it|that|this|your(?:\s+(?!our\b|we\b)[\w$€£¥₹.,%-]+){0,5})\s+for)\s+our\s*$/i;
const NOTE_VERB_IDIOM =
  /\b(?:i|we)(?:['’](?:ll|ve|d))?\s+(?:(?:will|would|can|have)\s+)?(?:note|noted|noting|pass(?:ed|ing)?|jot(?:ted|ting)?\s+down|share)\b/gi;
/** Pricing or company-offer claims that disqualify a sentence from counting as a neutral caller-figure recap. */
const OFFER_CLAIM =
  /\b(?:it(?:['’]s|\s+is)|that(?:['’]s|\s+is)|pricing|starts?\s+at|(?<!\byou\s+)charg(?:e|es|ing)|bill(?:s|ing)?|cost(?:s|ing)?|(?<!\byou\s+)offer(?:s|ing)?|pay(?:s|ing)?|(?:rate|fee|price)\s+is|is\s+the\s+(?:rate|fee|price|cost))\b/i;
/** Strict check for words that make a figure ours, run after stripping only the exact harmless note-taking idioms. */
const OURS = /\b(?:our|ours|we|we['’](?:re|ll|d|ve)|for you|to you)\b/i;

const withoutNoteIdioms = (sentence: string, partial = false): string => {
  let out = sentence
    .replace(PASS_RECIPIENT_IDIOM, '$1 ')
    .replace(SHARE_RECIPIENT_IDIOM, '$1 ')
    .replace(NOTE_FOR_RECIPIENT_IDIOM, '$1 ');
  if (partial) {
    out = out
      .replace(PARTIAL_PASS_RECIPIENT, '$1 ')
      .replace(PARTIAL_SHARE_RECIPIENT, '$1 ')
      .replace(PARTIAL_NOTE_RECIPIENT, '$1 ');
  }
  return out.replace(NOTE_VERB_IDIOM, ' ');
};

/**
 * Whether a sentence only says the caller's own figure back (PANT-3530). It has to name the figure as theirs (or
 * neutrally note it), carry no pricing/offer claim, and never speak of what we charge, give or take: saying a
 * price back is not agreeing to it, and never makes it ours.
 */
export const repeatsTheirs = (sentence: string, opts: { partial?: boolean } = {}): boolean => {
  if (!THEIRS_ATTRIBUTED.test(sentence) && !THEIRS_NOTE.test(sentence)) return false;
  if (OFFER_CLAIM.test(sentence)) return false;
  if (OURS.test(withoutNoteIdioms(sentence, opts.partial === true))) return false;
  return !commitsToFigure(sentence);
};
