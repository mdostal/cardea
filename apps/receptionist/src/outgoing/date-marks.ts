// Whether a text names a day or a time at all (s46-dates, PANT-4343). Such a message never leaves by itself: this is the
// guarantee, and it does not depend on reading the date right. So it is one plain question, asked before anything is
// compared, and in doubt the answer is yes. The only way out is the short list below of what is surely something else.
// It is stricter than the one in `date-other.ts`, whose gaps only cost a person a reason they did not need.
import { foreignDate, TEXT_MAX } from './date-words.js';

const NAMES = 'April|May|June|August|Jan';
const COUNTED =
  'sessions?|examples?|people|persons?|pages?|items?|times|options?|rooms?|seats?|places|guests?|children|kids|adults?|copies|photos?|files?|documents?|questions?|points|steps?|percent|%';
const LENGTH = 'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?';
const HOUR = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve';
/** A word that puts what follows at a time. */
const LED = '(?:at|by|on|in|within|after|before|around|about|until|till|from|to|between|since|than|for|say|@|-)';

/** What is surely no day and no time. */
const SURELY_NOT: readonly RegExp[] = [
  // A street with its number; a phone number written like one.
  /\b\d{1,5}\s+(?:\d{1,3}(?:st|nd|rd|th)\s+|(?:[A-Z][a-z'-]+\s+){1,2})(?:Street|Road|Avenue|Lane|Boulevard|Parkway|Highway)\b/g,
  /\b\d{1,3}(?:st|nd|rd|th)\s+(?:Street|Avenue|floor)\b/g,
  /(?<![\d-])\+\d(?:[\s().-]?\d){7,14}(?!\d)/g,
  /(?<![\d./:-])\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b(?![./:-]?\d)/g,
  // The number of an order or a room, never one that is written like a date or a clock.
  /\b(?:order|invoice|ticket|room|suite|floor|page|section|chapter|version)\s+(?:no\.?\s*|number\s+|#\s?)?\d+\b(?!\s*(?:[./:-]\s*\d|[ap]\.?\s?m\b|h\b|o'?\s?clock|(?:st|nd|rd|th)\b|(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))/gi,
  /[$€£]\s?\d[\d,]{0,12}(?:\.\d{2})?(?!\d)/g,
  /(?<![\d./:-])\b\d[\d,]{0,12}(?:\.\d{2})?\s?(?:€|£|euros?\b|dollars?\b|pounds?\b|USD\b|EUR\b|GBP\b)/g,
  /\b24\s?\/\s?7\b/g,
  // How long something takes, unless it says when: "in 20 minutes", "an hour later". "1500 hours" is a clock.
  new RegExp(
    `(?<!\\b${LED}\\s+(?:about\\s+|the\\s+|next\\s+)?)(?<![\\d./:-])\\b(?!\\d{4}\\s?h)(?:\\d{1,4}|${HOUR})(?:\\s?(?:-|to|or)\\s?(?:\\d{1,4}|${HOUR}))?(?:\\s|-)?(?:${LENGTH})\\b(?!\\s+(?:earlier|later|sooner|before|after|from|ago|ahead)\\b)`,
    'gi',
  ),
  // Counted things: "two examples", "4 people".
  new RegExp(
    `(?<!\\b${LED}\\s+)(?<![\\d./:-])\\b(?:\\d{1,4}|${HOUR})(?:\\s(?:or|to)\\s(?:\\d{1,4}|${HOUR}))?\\s?(?:${COUNTED})(?![a-z])`,
    'gi',
  ),
  // A greeting, a wish, a sign-off, somebody called June.
  /(?<=(?:^|\n)[ \t]*)good (?:morning|afternoon|evening)\b(?=[ \t]*(?:[,.!\n]|$)|[ \t]+[A-Z][a-z]+[ \t]*[,.!\n])/gi,
  /\bhave an? (?:good|great|nice|lovely|wonderful) (?:day|week|weekend|evening|afternoon|morning)\b(?=[ \t]*(?:[.!\n]|$))/gi,
  new RegExp(`(?<=\\b(?:Hi|Hello|Hey|Dear)[ ])(?:${NAMES})\\b(?=[ \\t]*[,.!\\n])`, 'g'),
  new RegExp(
    `(?<=(?:^|\\n)[ \\t]*(?:(?:[Kk]ind|[Bb]est|[Ww]arm|[Mm]any) )?(?:[Rr]egards|[Ww]ishes|[Bb]est|[Tt]hanks|[Cc]heers|[Ss]incerely)[,.]?\\s{1,3})(?:${NAMES})\\b(?:[ ][A-Z][a-z'-]+)?(?=\\s*$)`,
    'g',
  ),
  /\bMay(?= (?:I|we|you)\b)/g,
];

const UNITS = 'minutes?|hours?|days?|weeks?|months?|quarters?|years?';
const SOME = `an?|half an|the|${HOUR}|\\d+|(?:a )?(?:few|couple(?: of)?)|several|some`;
/** Anything a day or a time is written with. */
const MARKS: readonly RegExp[] = [
  /\p{Nd}/u,
  // A clock with its hands.
  /[\u{1F550}-\u{1F567}]/u,
  /\b(?:mon|tues?|wed(?:nes|s)?|thur?s?|fri|sat(?:ur)?|sun)(?:days?)?\b(?<!\bthe sun)/i,
  /\b(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b/i,
  /\bM(?:ay|AY)\b|\b(?:in|on|by|of|for|early|mid|late|this|next|last|until|till|before|after|since|during|or|and|to)[ -]may\b/,
  /\b(?:to-?day|to-?morrow|tomorow|tommorr?ow|tm(?:rw|r|w|o)|yesterday|to-?night|tonite|overnight)\b/i,
  /\b(?:mornings?|afternoons?|evenings?|nights?|noon|mid-?day|midnight|lunch(?:\s?time)?|dinner(?:\s?time)?|breakfast|dawn|dusk|sunrise|sunset)\b/i,
  /\b(?:week-?ends?|week-?days?|mid-?week|fortnights?)\b/i,
  /\b(?:EOD|EOB|EOW|COB)\b/i,
  /\b(?:end|close|start|beginning|middle|first half|second half|rest) of (?:the |this |next |your |our )?(?:business|day|week|month|quarter|year|play)\b/i,
  /\bfirst thing\b/i,
  new RegExp(
    `\\b(?:this|next|last|past|coming|following|same|previous|other|every|each) (?:${UNITS}|spring|summer|autumn|fall|winter)\\b`,
    'i',
  ),
  /\b(?:in|during|until|by|before|after|over) (?:the )?(?:spring|summer|autumn|winter|holidays?)\b/i,
  /\bweek (?:of|commencing|beginning|after|before)\b|\bday (?:after|before)\b/i,
  new RegExp(`\\b(?:in|within|after) (?:about |around |the next )?(?:${SOME}) (?:\\w+ )?(?:${UNITS})\\b`, 'i'),
  new RegExp(`\\b(?:${SOME}) (?:${UNITS}) (?:earlier|later|sooner|before|after|from|ahead|ago)\\b`, 'i'),
  /\b(?:half|quarter|ten|twenty|five) (?:past|to|after)\b|\bhalf[ -](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i,
  /\bo'?\s?clock\b/i,
  // An hour or a day in words, whatever stands around it; "one" only where it is said as an hour.
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:-?ish)?\b/i,
  /\b(?:at|by|around|until|till|before|after|from|between|say|to) one\b(?! of\b)|\bone (?:thirty|fifteen|forty|sharp|works|suits|pm|p\.m)\b/i,
  /\b(?:(?:four|fif|six|seven|eigh|nin)teenth|thirteenth|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf)th|(?:twen|thir)tieth|(?:twenty|thirty)[ -]\w+)\b/i,
  /\bon the (?:first|second|third)\b/i,
  // Agreeing to a time that was named before.
  /\b(?:see|meet|call|ring|speak (?:to|with)|talk (?:to|with)) you then\b|\b(?:until|till|by|before|after) then\b/i,
  /\b(?:first|second|third|last|next|earlier|later|other|same|that|this|new) (?:slot|time|date|appointment)\b/i,
  /\b(?:christmas|xmas|easter|new year'?s?|thanksgiving|hall?oween|valentine'?s?|labou?r day|memorial day|boxing day|independence day|ramadan|eid|hanukkah|diwali|passover)\b/i,
];

/** A long run of blanks makes some of the patterns slow, and says nothing. */
const narrow = (blanks: string) => (blanks.includes('\n') ? '\n' : ' ');

/** Whether a day or a time stands in it, in whatever language, or may stand in it. */
export function namesTime(text: string): boolean {
  if (text.length > TEXT_MAX) return true;
  let left = text
    .normalize('NFKC')
    // Word by word: one pattern for an address takes minutes over a long row of "a@a@a@".
    .replace(/\S+/g, (word) => (/^[^@]+@[^@]+\.[a-z]{2,}\W*$/i.test(word) ? ' ' : word))
    .replace(/\s+/g, narrow)
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    // Bold and underlined words, and signs nobody sees.
    .replace(/[*_~`\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    // A link says a day only where it is written like one.
    .replace(/(?:https?:\/\/|www\.)\S+/gi, (link) => (/\d[-/.:_T]\d/.test(link) ? link : ' '));
  for (const pattern of SURELY_NOT) left = left.replace(pattern, ' ').replace(/\s+/g, narrow);
  return MARKS.some((mark) => mark.test(left)) || foreignDate(left);
}
