// Whether the other party just said goodbye (PANT-4295). A guess from words is sometimes wrong, so nothing ends on it:
// they get a goodbye back, and the conversation ends only after `GOODBYE_WAIT_MS` of quiet. Whatever they say in that
// time is answered, and the goodbye is forgotten. Pure, and read by code only; nothing here is copied. English only.
import { asksForAMoment } from './quiet.js';

/** The quiet after a goodbye, counted from the last word of either side, before the conversation ends. */
export const GOODBYE_WAIT_MS = 5_000;

/** Words that may stand before a goodbye, or make up a whole answer, and mean nothing more. */
const FILLED =
  "(?:ok|okay|all good|no worries|alright|all right|right|great|perfect|good|cool|lovely|wonderful|excellent|nice|fine|sure|well|yes|yeah|yep|no|nope|and|so|then|now|oh|ah|um+|uh+|sorry|will do|you too|same to you|for now|again|everyone|everybody|(?:thank you|thanks|cheers)(?: (?:so|very) much| a lot| again)?(?: for (?:(?:all )?(?:your|the) )?(?:help|time|call|calling|patience|assistance|information|info|everything|having me|helping))?|(?:and )?(?:that(?:['’]s| is| was|s)|this is) (?:it|all)(?: from me| for (?:now|today))?|i appreciate it|appreciate it)";
const BYE = '(?:good ?-?bye|bye(?:[ -]?bye)*|buh-?bye|cheerio|farewell)';
const WHEN =
  '(?: (?:all|guys|around|there|then|soon|later|tomorrow|tonight|again|next (?:week|time|month)|(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day))*';
const PART = `(?:${BYE}|(?:(?:i|we)(?:['’]?ll| will) )?see (?:you|ya)${WHEN}|(?:(?:i|we)(?:['’]?ll| will) )?(?:talk|speak)(?: (?:to|with) (?:you|ya))? (?:later|soon|tomorrow)|(?:you )?(?:have|enjoy) (?:an? |the )?(?:(?:very|really) )?(?:(?:good|nice|great|lovely|wonderful|blessed) )?(?:rest of (?:your|the) )?(?:day|one|evening|afternoon|morning|night|week|weekend)|(?:you )?take care(?: of yourself)?|good ?night)`;

const NOTHING_MORE = new RegExp(`^(?:${FILLED}(?: |$))+$`, 'iu');
const WHOLLY_PARTING = new RegExp(`^(?:${FILLED} )*${PART}(?: (?:${FILLED}|${PART}))*$`, 'iu');
const WHOLLY_BYE = new RegExp(`^(?:${FILLED} )*${BYE}(?: (?:${FILLED}|${PART}))*$`, 'iu');
/** In the clause before a goodbye these make it something said about one: "then he just said, bye". */
const LEADS_TO_BYE =
  /\b(?:say|saying|said|says|tell|told|word|spell|mean|like|went|called|named)$|^(?:if|when|whenever|before|until|because)\b/iu;
const ASKS_FIRST =
  /^(?:can|could|may|shall|should|would|will(?! do\b)|do|does|did|is|are|am|was|were|where|what|when|how|who|why|which)\b/iu;
/** Any word of parting, wherever it stands: enough to wait before an end the model chose. */
const PARTS_SOMEHOW = new RegExp(
  `(?:^| )(?:${BYE}|(?:got to|gotta|have to|need to|must|should|better) (?:go|get going|run|leave|jump|hang up|head out))(?: |$)`,
  'iu',
);
/** A line that is only this says thanks. */
const THANKS = /\b(?:thank|thanks|cheers|appreciate|you too|same to you)\b/iu;

const plain = (text: string): string =>
  text
    .replace(/[^\p{L}\p{N}'’\s-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
const sentencesOf = (said: string): string[] =>
  said.match(/[^.!?…]+[.!?…]*/gu)?.filter((one) => /\p{L}/u.test(one)) ?? [];
const withoutFilled = (text: string): string => text.replace(new RegExp(`^(?:${FILLED} )+`, 'iu'), '');
/** "Thanks, Robin.", "bye, Robin": the name at the end changes nothing. */
const withoutName = (sentence: string): string => plain(sentence).replace(/ \p{Lu}\p{Ll}+$/u, '');
const asks = (sentence: string): boolean =>
  sentence.includes('?') || ASKS_FIRST.test(plain(sentence)) || ASKS_FIRST.test(withoutFilled(plain(sentence)));

/** Their last sentence that says more than thanks, when the thanks come after others; every sentence of theirs. */
function lastOf(said: string): { all: string[]; last: string } {
  const all = sentencesOf(said);
  let at = all.length - 1;
  while (at > 0 && NOTHING_MORE.test(withoutName(all[at] as string))) at -= 1;
  return { all, last: all[at] ?? '' };
}

/** Whether what they said ends the conversation: a goodbye of its own at the end, and nothing asked in that turn. */
export function saysGoodbye(said: string): boolean {
  const { all, last } = lastOf(said);
  if (last === '' || all.some(asks)) return false;
  if (WHOLLY_PARTING.test(withoutName(last)) || WHOLLY_PARTING.test(plain(last))) return true;
  // "I'll call back later, bye."
  const clauses = last.split(/[,;:–—]+/u).filter((one) => plain(one) !== '');
  for (let i = 1; i < clauses.length; i += 1) {
    const rest = clauses.slice(i).join(' ');
    if (!LEADS_TO_BYE.test(plain(clauses[i - 1] as string)) && WHOLLY_BYE.test(withoutName(rest))) return true;
  }
  return false;
}

/** Whether it may be a goodbye: an end the model chooses on it waits for the quiet as well. */
export const mayBeLeaving = (said: string): boolean => saysGoodbye(said) || PARTS_SOMEHOW.test(plain(said));

const MOMENT =
  '(?:please|just|wait|hold on|hang on|bear with me|(?:give me |just )?(?:one|a) (?:moment|minute|second|sec|min))';
const ONLY_A_MOMENT = new RegExp(`^(?:(?:${MOMENT}|${FILLED}|${PART})(?: |$))+$`, 'iu');

/**
 * Whether they only asked for a moment beside a goodbye, which is then most likely for somebody else: "bye Lena, hang
 * on". Nothing is said to that. With anything more in the line it is a turn like any other, and is answered.
 */
export const onlyAMoment = (said: string): boolean =>
  asksForAMoment(said) &&
  mayBeLeaving(said) &&
  sentencesOf(said).every((sentence) => {
    const words = plain(sentence);
    // One name may stand in it, whichever of its capitalised words that is.
    const without = [...words.matchAll(/(?<!\p{L})\p{Lu}\p{Ll}+/gu)].map(({ 0: name, index }) =>
      plain(words.slice(0, index) + words.slice(index + name.length)),
    );
    return [words, ...without].some((left) => ONLY_A_MOMENT.test(left));
  });

/** Whether a line is nothing but a goodbye or thanks: after a goodbye it lets the quiet run on. */
export function onlyParting(said: string): boolean {
  if (said.includes('?')) return false;
  const words = withoutName(said);
  return WHOLLY_PARTING.test(words) || (NOTHING_MORE.test(words) && THANKS.test(words));
}

/** Whether they were leaving by the last of `lines`, their own in order: "Okay, bye." and then "Thanks." still is. */
export function saidGoodbye(lines: readonly string[]): boolean {
  const last = lines.findLast((line) => saysGoodbye(line) || !onlyParting(line));
  return last !== undefined && saysGoodbye(last);
}

/** A greeting, and what fills a pause. */
const GREETS =
  '(?:can you hear me|(?:is |are )?(?:anyone|anybody|somebody|someone|you) there|how are you(?: today)?|oops|hello|hi|hey|hiya|there|good (?:morning|afternoon|evening|day)|morning|afternoon|evening|hm+|er+|mm+|mhm|uh huh|is|please|you)';
/** The whole of a call to a wrong number: "sorry, I think I have the wrong number". */
const WRONG_NUMBER =
  "(?:(?:i think )?(?:i(?:['’]?ve| have)?(?: got| must have)? |it(?:['’]?s| is) |this is )?(?:dialled |dialed |called )?(?:the |a )?wrong number)";
const EMPTY = new RegExp(`^(?:(?:${GREETS}|${FILLED}|${PART}|${WRONG_NUMBER})(?: |$))+$`, 'iu');

/**
 * Whether `lines`, all that the other party said, hold anything but greetings, goodbyes and a wrong number. No guess
 * whether it is a message: one word more, and it says something (PANT-4295).
 */
export function saidSomething(lines: readonly string[]): boolean {
  const all = plain(lines.map((line) => `${line} `).join(''));
  return /[\p{L}\p{N}]/u.test(all) && (!EMPTY.test(all) || /^(?:no|yes|nope|yep|yeah)$/iu.test(all));
}

/** A sentence that asks for something, with a question mark or without one. */
const ASKS =
  /\?|\b(?:let me know|tell me|may i have|could you|can you|please (?:share|give|send|provide|say|hold|wait|repeat))\b/iu;
/** A goodbye in a line of ours. */
const PARTS =
  /\b(?:good ?-?bye|bye|take care|good ?night|see you|(?:talk|speak) (?:to you )?(?:later|soon)|have a (?:\w+ )?(?:good|nice|great|lovely|wonderful) \w+)\b/iu;
const spoken = (text: string): string[] => text.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/gu) ?? [];

/** `text` with what may be said to somebody who is leaving: no question, and a goodbye at its end. */
export function onlyGoodbye(text: string): string {
  const left = spoken(text)
    .filter((one) => !ASKS.test(one))
    .join('')
    .trim();
  if (!/\p{L}/u.test(left)) return 'Goodbye.';
  return PARTS.test(left) ? left : `${left} Goodbye.`;
}
