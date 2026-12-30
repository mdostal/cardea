// What a date is said for (s46-dates, PANT-4343): a day of the meeting, one that is refused, one that was, or one of
// another errand. A "not" never switches the check off: only a refusal that stands right at the date rules it out. In
// doubt a date counts as one of the meeting, so that the operator is asked rather than a stranger told a wrong day.
import type { Day, Mention, Odd, Read } from './date-words.js';

/** `visit`: somebody comes, is expected or has to be ready. `maybe`: another errand, but at a time of the clock. */
export type Use = 'meeting' | 'visit' | 'maybe' | 'refused' | 'was' | 'errand';

/** Speaks of meeting, calling or booking. */
const MEETING =
  /\b(?:call(?!ed)(?:s|ing)?|meet(?:ings?|s|ing)?|appointments?|talk(?:s|ing)?|speak(?:ing)?|chat|visit(?:s|ing)?|book(?:ed|ings?)?|slots?|sessions?|demo|invit(?:e|es|ation|ations)|interview|see (?:you|us|me)|join(?:ing)?|dates?|time(?:s)?|schedul\w*|reschedul\w*|calendar|come by|drop by|stop by|have you down|there)\b/i;
/** Offers, asks for or settles a time. */
const SETTLES =
  /\b(?:see (?:you|us)|look(?:ing)? forward|how about|what about|let'?s|let us|works?|suits?|confirm\w*|agree\w*|book(?:ed|ing)?|scheduled?|reschedul\w*|planned|set (?:for|to)|down for|invit\w+|appointment|slot|moved? (?:it |this |our \w+ |the \w+ )?to|until then|meet\b|instead|free|available|possible|convenient|prefer|better|perfect|fine|okay?|good for|propose|suggest|offer you|take|keep|stays?|remains?|time)\b/i;
const ASKS_LEAVE = /\b(?:shall|can|could|should|may|might|would) (?:we|you|i)\b/i;
/** Something that is over. */
const WAS =
  /\b(?:was|were|been|met|spoke|talked|discussed|called|wrote|written|sent|got|received|came|saw|founded|moved|launched|opened|started|visited|missed|asked|mentioned|answered|reached|sending|reaching|paid|dated|since)\b/i;
/** "It was good to meet you this morning." */
const PLEASED =
  /\bwas\s+(?:\w+\s+)?(?:good|great|nice|lovely|wonderful|a pleasure)\s+(?:to\s+)?(?:meet|talk|speak|see|have|hear|chat)/i;
const THANKS = /\b(?:thanks?|thank you|sorry|apolog\w+)\b/i;
/** Another errand than the meeting: what is sent, answered, paid or due. */
const ERRAND =
  /\b(?:send(?:s|ing)?|sent|repl(?:y|ies)|answers?|get back|come back to|forward(?:ed)?|deliver\w*|ship(?:s|ped)?|pay|finish\w*|prepare|publish\w*|follows?|upload|e-?mail|let you know|let me know|hear (?:from|back)|be in touch|check|write|ready|done|due|deadline|need|want|expect|arrives?|submit|file|sign)\b/i;
/** Said of what is sent, and as well of whoever comes to the meeting. */
const VISIT =
  /\b(?:arriv\w*|expect\w*|need(?:s|ed)? you|deliver(?:y|ies)|check(?:s|ing|ed)?[- ]in|ready for|(?:please|you|to) (?:be|get) ready|you(?:'ll| will| should| must) (?:\w+ )?be ready)\b/i;
/** What is sent arrives as well, and nobody has to be there. */
const SENT =
  /\b(?:parcel|package|packet|letter|order|invoice|quote|contract|form|paper|papers|documents?|mail|link)\b/i;
const YOU_GET =
  /\b(?:you(?:'ll| will)|will) (?:have|get|receive) (?:it|them|that|this|the|your|everything)\b|\bpick (?:it|them|that) up\b/i;
/** "Friday is wide open", "we are open Friday, what time suits you?": that day is offered. */
const OPEN = /\bopen\b/i;
const OFFERS =
  /\bwide open\b|\ball day\b|\bfor you\b|\bstill open\b|\b(?:what|which) (?:time|hour)\b|\bmorning or afternoon\b|\b(?:tell|give) (?:me|us)\b|\b(?:name|pick|choose)\b|\bwhen (?:would|do|can)\b/i;
/** When somebody is there or not, and opening hours. */
const PRESENCE =
  /\b(?:(?:am|are|is|be|'m|'re|'s)\s+(?:\w+\s+){0,2}?(?:away|back|out|off|closed|travell?ing|open)|on (?:holiday|vacation|leave)|(?:opening|office|our|business|working) hours|hours are|break|holidays?|closed|closes?|opens?)\b/i;

const HOURS = /\b(?:opening|office|business|working|our) hours\b/i;

const CANNOT =
  "(?:can'?t|cannot|can not|couldn'?t|could not|won'?t(?: be able to)?|will not(?: be able to)?|(?:un|not )able to)";
const ADVERB = '(?:(?:unfortunately|really|also|actually|sadly|probably|definitely|either|even|still)\\s+)*';
/** "Any day next week but": everything else will do. */
const ALL_BUT =
  '(?:any|every|all|each|no|whatever|whichever)(?:\\s+(?:other|single|day|days|time|times|morning|mornings|afternoon|afternoons|evening|weekday|weekdays|of|in|the|this|next|week|month)){0,6}\\s+but';
const TO_DAY = '(?:\\s+(?:on|at|for|in|from|until|during|the|this|next|week of))*\\s*';
/** A refusal that ends right before the date. */
const REFUSED_BEFORE = new RegExp(
  [
    `\\b${CANNOT}\\s+${ADVERB}(?:do|make|manage|meet|talk|speak|call|come|attend|join|offer|be there|take)(?:\\s+(?:it|you|us|that|there|a call|the call|our call))?${TO_DAY}$`,
    '(?<!\\b(?:why|if|or|sure|not only)\\s)\\bnot(?:\\s+(?:on|at|for|in|during))?(?:\\s+the)?(?:\\s+week\\s+of(?:\\s+the)?)?\\s*$',
    `\\b(?:except(?: for)?|other than|apart from|anything but|${ALL_BUT}(?:\\s+not)?)${TO_DAY}$`,
    `\\b(?:any|every|all|anything|anytime|whatever)\\b[^,.!?\\n]{0,40}\\b(?:works?|suits?|fine|good|ok(?:ay)?|possible)(?:\\s+for\\s+(?:me|us))?,?\\s+but(?:\\s+not)?${TO_DAY}$`,
    // Called off, by whoever says it.
    `\\b(?:cancel(?:s|l?ed|l?ing)?|call(?:ed|ing)? off|cancellation of|skip|(?:tak(?:e|en|ing)|took|remov(?:e|ed|ing)) )\\b(?:(?!\\b(?:instead|and|to|until|till|by|for)\\b)[^,;.!?\\n]){0,40}$`,
    `(?<!\\bnot\\s)\\b(?:busy|unavailable|away|out of (?:the )?office|fully booked|booked (?:up|out|solid)|on holiday|tied up)${TO_DAY}$`,
    `\\b(?:not|n'?t)\\s+${ADVERB}(?:free|available|possible|around|here)${TO_DAY}$`,
    `\\b(?:no|n'?t have (?:any |a )?|n'?t got (?:any |a )?)\\s*(?:time|slot|room|space)(?:\\s+(?:left|free))?${TO_DAY}$`,
  ].join('|'),
  'i',
);
/** One that begins right behind it. */
const REFUSED_AFTER = new RegExp(
  [
    `^[\\s,]*${ADVERB}(?:(?:does|do|will|would|can|is|are|was)\\s*(?:not|n'?t)|won'?t|can'?t|cannot)\\s+(?:(?:really|actually|unfortunately|be|a|an|so|very|quite|currently|that)\\s+)*(?:works?|suits?|fits?|possible|good|great|ideal|free|available|convenient|option|doable|okay?|fine|happen)\\b`,
    `^(?:\\s+at\\s+[\\d:]+)?[\\s,]*${ADVERB}(?:no longer\\s+(?:works?|suits?|fits?|possible|free|available)|(?:is|was|has been|must be|has to be)\\s+(?:\\w+\\s+)?(?:cancell?ed|called off|off)\\b|(?:is|are) no longer\\b)`,
    // "I have taken Thursday off the calendar"
    `^\\s+(?:off|out of)\\b(?:\\s+(?:the|our|your)\\b)?`,
    `^[\\s,]*(?:is|are|looks?)\\s+(?:(?:already|fully|unfortunately|completely|sadly)\\s+)*(?:full|taken|gone|busy|booked|bad|difficult|impossible|too (?:early|late|short)|blocked|unavailable|no good)\\b`,
  ].join('|'),
  'i',
);
/** A "not" that refuses nothing. */
const HARMLESS =
  /\b(?:(?:can'?t|cannot|can not) wait|(?:don'?t|do not|won'?t|didn'?t|haven'?t|never) (?:forget|forgotten|mind|worry|hesitate|need|want to (?:cancel|move|change))|(?:not|no) (?:a |any )?(?:problem|trouble|issue|need|worries)|why (?:don'?t|not)|(?:can'?t|couldn'?t|shouldn'?t) (?:we|you)|not only|would not mind|wouldn'?t mind|(?:won'?t|not) be late|if (?:it'?s )?not|or not)\b/gi;
const NOT = /\b(?:\w+n'?t|cannot|not|never|nobody|unable|no longer|neither|hardly)\b/i;
/** "No need to cancel Tuesday", "please do not cancel": it stays. */
const KEPT =
  /\b(?:no need to|not|n't|never|without|rather than|instead of)\s+(?:\w+\s+){0,3}?(?:cancel\w*|call\w* off|skip)\b/gi;
/** Whether a "not" stands in it that means something. */
export const denies = (words: string): boolean => NOT.test(words.replace(HARMLESS, ' '));

const BREAK =
  /[.!?;\n]+(?=\s|$)|\n|,\s|\s-\s|(?<!\b(?:any|every|all|each|no|whatever|whichever|anything|anytime)\b[^,.!?;\n]{0,50})\bbut\b|\bhowever\b|\band\s+(?=(?:we|i|you|they|see|then|let'?s|look)\b)/gi;
export interface Around {
  /** The words of its clause before it, and those behind it. */
  readonly before: string;
  readonly after: string;
  readonly clause: string;
  /** The whole sentence with its end. */
  readonly sentence: string;
}
/** How far the words around a date are looked at. */
const NEAR = 240;

export function around(words: string, { start, end }: { start: number; end: number }): Around {
  const head = words.slice(Math.max(0, start - NEAR), start);
  const tail = words.slice(end, end + NEAR);
  const cut = [...head.matchAll(BREAK)].at(-1);
  const before = cut === undefined ? head : head.slice(cut.index + cut[0].length);
  const after = tail.slice(0, [...tail.matchAll(BREAK)][0]?.index);
  const from = [...head.matchAll(/[.!?](?=\s)|\n/g)].at(-1);
  const to = /[!?\n]|\.(?=\s|$)/.exec(tail);
  const said = words.slice(start, end);
  return {
    before,
    after,
    clause: `${before} ${after}`,
    sentence: `${from === undefined ? head : head.slice(from.index + 1)}${said}${to === null ? tail : tail.slice(0, to.index + 1)}`,
  };
}

/** Whether the day stands beside the action and is not what the action is done to: "send it by Friday", not "check Friday". */
const beside = (before: string, said: string): boolean =>
  /^(?:to(?:day|night|morrow)|(?:this|next|last|in|the week)\b)/i.test(said) ||
  /\b(?:on|by|until|till|before|after|since|from|of|in|this|last|next|during|around|at)\s+(?:the\s+)?$/i.test(before) ||
  (/\s\S+\s+$/.test(before) && !/\b(?:for|the|your|our|with|is|a)\s+$/i.test(before));

interface Placed {
  readonly said: string;
  readonly day?: Day;
  readonly near: boolean;
  /** One time of the clock beside it. */
  readonly clock: boolean;
  /** One day, and no stretch of them. */
  readonly one: boolean;
}

function useOf(at: Around, { said, day, near, clock, one }: Placed, today: Day): Use {
  const { before, after, clause, sentence } = at;
  if (
    !/^\s*(?:if|unless|in case)\b/i.test(before) &&
    (REFUSED_BEFORE.test(before.replace(KEPT, ' ')) || REFUSED_AFTER.test(after))
  )
    return 'refused';
  const settles =
    SETTLES.test(clause) || (ASKS_LEAVE.test(clause) && !ERRAND.test(before)) || /\bfor\s+(?:the\s+)?$/i.test(before);
  const gone = day !== undefined && day < today;
  if ((near || gone) && !clock && PLEASED.test(before)) return 'was';
  const words = clause.match(/[a-z]{2,}/gi)?.length ?? 0;
  // A day that is over, or said the way one that is over is said.
  if (gone && !settles && !clock && words > 1) return 'was';
  if (
    !settles &&
    !clock &&
    (near || gone || day === today) &&
    beside(before, said) &&
    (WAS.test(before) || WAS.test(after) || THANKS.test(clause))
  )
    return 'was';
  if (one && OPEN.test(clause) && !HOURS.test(sentence) && OFFERS.test(sentence)) return 'meeting';
  if (settles) return 'meeting';
  // "The gate closes at 10 PM."
  if (clock && day === undefined && /\b(?:clos|open)(?:es?|s|ing)\b/i.test(clause)) return 'errand';
  const meets = MEETING.test(clause);
  if (VISIT.test(clause) && (clock || !SENT.test(clause))) return 'visit';
  if (!meets && (ERRAND.test(before) || YOU_GET.test(before)) && beside(before, said))
    return clock ? 'maybe' : 'errand';
  if (!clock && PRESENCE.test(clause) && !/\bopen (?:to|for)\b/i.test(clause)) {
    // "We are open Wednesday" may be an answer to "when?"; our office hours and holidays are none.
    if (!meets || /\bhours\b/i.test(clause)) return 'errand';
  }
  if (!clock && HOURS.test(sentence) && !SETTLES.test(sentence)) return 'errand';
  return 'meeting';
}

const clockIn = ({ time }: Mention): boolean =>
  time !== undefined && (time.to === undefined || (time.to - time.from <= 4 * 60 && time.bound === undefined));

/** What a date of ours, or of theirs, is said for. */
export function useIn(words: string, mention: Mention, today: Day): Use {
  if (mention.over) return 'was';
  return useOf(
    around(words, mention),
    {
      said: mention.said,
      ...(mention.to === undefined ? {} : { day: mention.bound === undefined ? mention.to : (mention.from as Day) }),
      near: mention.near === true || mention.period === true,
      one: mention.from !== undefined && mention.from === mention.to && mention.bound === undefined,
      clock: clockIn(mention),
    },
    today,
  );
}

/** Whether something that could not be read matters: a date does unless it is said for something else, any other mark beside a meeting. */
export function matters(words: string, odd: Odd, today: Day, mentions: readonly Mention[]): boolean {
  const at = around(words, odd);
  const use = useOf(
    at,
    {
      said: words.slice(odd.start, odd.end),
      near: true,
      one: false,
      clock: /\d\s*[ap]\.?m|\d:\d/i.test(words.slice(odd.start, odd.end)),
    },
    today,
  );
  if (use === 'refused' || use === 'was' || use === 'errand') return false;
  if (odd.date) return true;
  const { sentence } = at;
  const from = odd.start - sentence.length;
  return (
    SETTLES.test(sentence) ||
    MEETING.test(sentence) ||
    // Nothing else is said: it is the answer.
    (sentence.replace(words.slice(odd.start, odd.end), '').match(/\p{L}{2,}/gu)?.length ?? 0) < 3 ||
    mentions.some((one) => one.start > from && one.start < odd.end + sentence.length && sentence.includes(one.said))
  );
}

/** Asks for a day or a time, and not about something else on that day. */
const ASKS =
  /\b(?:can|could|may|would|shall|will) (?:\w+ ){1,3}(?:come|stop|drop|visit|call|meet|be there)\b|\b(?:(?:can|could|shall|should|would|may|might) (?:you|we|i|it|that|this)|works?|suits?|free|available|around|possible|ok(?:ay)?|good|fine|better|prefer|rather|instead|how about|what about|meet|talk|call|slot|move)\b/i;
const DATE_WORD =
  /\b(?:(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)[a-z]*|may|am|pm|at|on|or|and|the|to|from|then)\b/gi;
/** A question that names a day and asks for no time with us: "Are you at the fair on Friday?" */
export const asideQuestion = (sentence: string): boolean =>
  /\?\s*$/.test(sentence) &&
  !ASKS.test(sentence) &&
  (sentence.replace(DATE_WORD, ' ').match(/[a-z]{2,}/gi)?.length ?? 0) > 2;
export const asksFor = (sentence: string): boolean =>
  (/\?\s*$/.test(sentence) && ASKS.test(sentence)) || /\b(?:better|prefer|rather|instead)\b/i.test(sentence);

/** The dates of our own text that are about the meeting, and what of it could not be read. */
export function ofMeeting(read: Read, today: Day): Read {
  const mentions = read.mentions.flatMap((one): Mention[] => {
    const use = useIn(read.words, one, today);
    return use === 'meeting' ? [one] : use === 'visit' || use === 'maybe' ? [{ ...one, doubt: true }] : [];
  });
  return { ...read, mentions, odd: read.odd.filter((one) => matters(read.words, one, today, mentions)) };
}
