// A real talk before the put-through (PANT-4292). A caller who brings a new project was put through, or offered a time,
// after one line. Code now holds putting through and booking until they answered a set number of real questions
// (`house_rules.questions_first_<kind>`). It decides only when, never who: the action gate (gate.ts) still says whether
// a caller may be put through at all, and runs first.
//
// Everything is read from the conversation as it stands, so an early model call, a retry and a repeated turn all see the
// same thing. Their words are read here and go nowhere: the notice for the model is fixed text with a count in it.
//
// Not held up: somebody urgent, family and people the operator knows, somebody on the always-through list, somebody who
// asks for a person or a time a second time, and somebody who will not answer. Nobody is held up for longer than their
// first four turns, whatever they bring and whatever was asked, so this can never go on without end.
import { type GateHold, type HistoryMessage, saidGoodbye, saysGoodbye } from '@cardea/conversation';
import type { EnquiryKind, HeardKind, HouseRules } from '../contracts/index.js';
import { leftSomething } from './something-left.js';

export const ENQUIRY_KINDS = ['project', 'job', 'partner', 'other'] as const satisfies readonly EnquiryKind[];

const sentences = (text: string): string[] =>
  (text.match(/[^.!?]+[.!?]*/g) ?? []).map((sentence) => sentence.trim()).filter(Boolean);

// ---- What they bring ----

const WANTS =
  /\b(?:(?:we|i)(?:'d|’d| would)?(?: really| also| just)? (?:need|want|like|plan|hope|could use)|(?:we|i)(?:'re|’re| are|'m|’m| am) (?:looking|hoping|planning|trying|thinking)|looking (?:for|to|into)|(?:can|could|would|do) you(?: guys| maybe| also)? (?:help|build|make|do|design|develop|automate|offer)|help (?:us|me|with|to|optimi[sz]ing|improving|building|automating)|(?:hire|work with) (?:you|someone|somebody|an? \w+))\b/i;
const WORK =
  /\b(?:optimi[sz]\w*|improv\w+|automat\w+|streamlin\w+|speed(?:ing)? up|build|(?<!\b(?:the|a|an|our|my|your|his|her|their|this|that) )building(?! (?:permits?|sites?|managers?|management|inspect\w+|owners?|works?|materials?|regulations?)\b)|develop\w*|redesign\w*|design\w*|migrat\w+|integrat\w+|implement\w*|moderni[sz]\w*|digiti[sz]\w*|consult\w*|(?<!\b(?:your|his|her) )(?:web ?site|app|software|system|process(?:es)?|workflows?|online shop|web ?shop|platform|strategy))\b/i;
const HAS_PROJECT =
  /\b(?:have|got|with|about|for|on|discuss|start(?:ing)?|new|bring) (?:an? |our |my |this |the )?(?:\w+ ){0,2}?project\b/i;
const QUOTE = /\b(?:an? (?:quote|estimate|proposal)|what (?:it|that|this) would cost)\b/i;
/** Theirs already: a client, work that runs, a call returned. Not a new project, unless they say so. */
const RUNNING =
  /\b(?:(?:i am|i'm|i’m|we are|we're|we’re) (?:already )?(?:an? )?(?:(?:existing|current|old|long-?time) )?(?:client|customer)s?\b|(?:existing|current|ongoing|running) (?:client|customer|(?:\w+ ){0,2}project)|you (?:built|made|did|are building|are making)|(?:already|been) working with you|project you|(?:returning|got) (?:your|his|her|their|a) (?:missed )?call|follow(?:ing)?[- ]up|(?:about|regarding|on|with|check) (?:my|our|the|an) (?:invoice|appointment|order)(?! (?:process|system|flow|form)))\b/i;
const NEW_ONE = /\b(?:new|another|second|next|different) (?:\w+ )?(?:project|idea|website|app|job)\b/i;
const JOB =
  /\b(?:recruiter|recruitment agency|job|vacanc(?:y|ies)|open (?:position|role)|(?:position|role) (?:that|for|as|with|at|open)|apply(?:ing)? for|application for|my (?:cv|resume|résumé)|are you hiring|hire (?:him|her|them))\b/i;
const PARTNER =
  /\b(?:partner(?:ship|ing)|partner with|refer(?:ral|rals|ring)? (?:\w+ ){0,3}(?:clients?|customers?|work|leads?|fee)|referral|joint venture|white[- ]label|send each other)\b/i;
const SELLS =
  /\b(?:we (?:offer|sell|provide|help (?:companies|businesses|clients|firms|teams|people))|i (?:sell|offer|represent)|our (?:service|product|agency|solution)s? (?:can|could|helps?|will|is|are)\b|special (?:price|offer)|free (?:trial|demo|audit))\b/i;

/** Wanting to speak to somebody is no wish for work done: what it is about says that, if anything does. */
const WANTS_TO_SPEAK =
  /\b(?:(?:i|we)(?:'d|’d| would|'m|’m| am|'re|’re| are)?(?: really| also| just)* (?:need|want|wanted|like|love|prefer|hope|hoping|have|trying|looking)|(?:can|could|may) (?:i|we)(?: please)?)(?: to)? (?:speak|talk|chat|get (?:in touch|hold)|be (?:put through|connected)|reach)\b(?: (?:to|with|of))?[^.,;!?]*?(?=\b(?:about|regarding|because|and|so)\b|[.,;!?]|$)/gi;
/** "... about building a website", "about a new website for us". */
const ABOUT_WORK =
  /\b(?:about|regarding) (?:(?:building|developing|designing|redesigning|creating|making|automating|optimi[sz]ing|improving|streamlining|speeding up|moderni[sz]ing|digiti[sz]ing|migrating|integrating|implementing) (?:an?|our|my|the|some|new)\b|(?:an? |some )?new (?:\w+ )?(?:web ?site|app|software|system|online shop|web ?shop|platform)\b)/i;

/** The kind one line of theirs says, if it says one. */
function kindIn(line: string): EnquiryKind | 'running' | undefined {
  const fresh = NEW_ONE.test(line);
  if (RUNNING.test(line) && !fresh) return 'running';
  for (const sentence of sentences(line)) {
    if (JOB.test(sentence) && !HAS_PROJECT.test(sentence)) return 'job';
    if (PARTNER.test(sentence)) return 'partner';
    if (SELLS.test(sentence)) return 'other';
    if (HAS_PROJECT.test(sentence) || QUOTE.test(sentence) || ABOUT_WORK.test(sentence)) return 'project';
    const wish = sentence.replace(WANTS_TO_SPEAK, ' ');
    if (WANTS.test(wish) && WORK.test(wish)) return 'project';
  }
  return undefined;
}

// ---- Questions and answers ----

/**
 * Asked of everybody, or about the call itself: no question about what they need. Narrow on purpose: "what else slows
 * you down?", "which company handles your invoices?" and "how do customers reach you?" are about their work.
 */
const ROUTINE = [
  /\b(?:your|full|last|first|sur) ?names?\b(?! of)|\b(?:an?|the|what) name\b(?! of)|\bwho (?:am i|is calling|are you|do i have)\b|\bwho is this\W*$|\bspell\b/i,
  /\b(?:what|which) (?:company|business|firm|organi[sz]ation)\b(?=\W*$| (?:are you|is (?:this|that|it))\W*$| (?:are you|is (?:this|that|it)|do you)\b[^?]*\b(?:with|from|for|represent|calling)\b)|\bname of (?:the|your) (?:company|business|firm|organi[sz]ation)\b|\bcalling from\b|\bwho are you with\b/i,
  /\b(?:your|best|good) (?:e-?mail|phone|telephone|mobile)\b(?! (?:system|volume|traffic|list|campaign|marketing|support|team|calls?|line|bill))|\b(?:e-?mail|phone|telephone|mobile|call ?back|contact) (?:address|number|details?)\b|\b(?:(?:i|we|he|she|they|somebody|someone) (?:(?:can|could|may|should) )?|(?:can|could|may|should) \w+ |to )reach you\b(?! (?:goal|target))|\bget back to you\b|\b(?:best|good|right|your|that|this) (?:\w+ )?number (?:to|for|is|you)\b|\b(?:your|what) number\b(?! (?:should|do you want|would you like|matters|needs|are you|of))|\bcall you (?:back|on|at)\b/i,
  /\b(?:is|was|did i get|have i got|do i have) (?:that|this|it)(?: all)? (?:right|correct)\b|(?:^|[,;:]\s*)(?:is that )?(?:right|correct|yes)\?$|^(?:so |and )?you(?:'re|’re| are)\b.*\b(?:right|correct)\?$/i,
  /\bhow (?:can|may|could) (?:i|we) (?:help|assist)\b|\bwhat can (?:i|we) do(?: for you)?(?: today)?\W*$|\bwhat brings you\b|\b(?:what|which) (?:is|'s|’s|are)? ?(?:this|it|(?:this|the|your) (?:call|enquiry|matter))(?: is)? (?:about|regarding|concerning)\b|\bwhat(?:'s| is|’s) (?:it|this|that) (?:about|regarding|for)\b|\bcalling about\b|\breason for (?:your|the|this) (?:call|enquiry|calling)\b/i,
  /\b(?:anything|something) else\b(?! that\b)(?=\W*$| (?:i|we|for (?:you|me|us|today)|today|to (?:add|pass|say|tell|note)|you (?:need|want|would like|(?:want|need|like) to (?:add|say|tell|ask|pass)))\b)(?![^?]*\b(?:slows?|improve|chang|automat|take|cost))|\bwhat else can (?:i|we) (?:do|help)\b/i,
  /^(?:(?:and|so|ok(?:ay)?|thanks|great|well|then|would it help if|or)[,\s]+)*(?:shall|should|may|can|could) i (?:please )?(?:put|connect|transfer|book|schedule|arrange|set up|take|pass|have|get|help|call|send|offer|let|leave|tell|give|ask (?:who|your|what your|for)|find (?:you|out who)|check (?:his|her|the|a) )|\b(?:would|do) you (?:like|want|prefer) (?:to (?:speak|talk|book|leave|schedule|wait|be (?:put|connected|transferred))|me to|a (?:call|time|meeting|message))\b|\bwant me to\b/i,
  /\b(?:what|which) (?:day|time|date|slot)s? (?:works?|suits?|would (?:suit|work|be (?:good|best))|is (?:best|good)|do you (?:prefer|want|like)|should (?:i|we)|are you (?:free|available))\b|\bwhen (?:are you (?:free|available)|works|suits|can you (?:talk|meet|speak))\b|\b(?:does|would|is|how about|what about)\b[^?]*\b(?:tomorrow|morning|afternoon|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b[^?]*\b(?:works?|suits?|good|ok(?:ay)?|free|better)\b/i,
  /\b(?:are you (?:still )?there|can you hear|hear me|repeat that|say that again|once more)\b/i,
];

/** Whether one sentence of ours asks about their work, and not a name, a company, a number, a time or "is that right?". */
export const asksAboutTheirWork = (sentence: string): boolean =>
  /\?["')\]]*\s*$/.test(sentence) &&
  !ROUTINE.some((routine) => routine.test(sentence.replace(/\b(?:may|can|could) i (?:just |quickly )?ask\b/i, ' ')));

const YES_OR_NO =
  /^(?:(?:and|so|ok(?:ay)?|thanks|great|got it|right|well)[,\s]+)*(?:is|are|was|were|do|does|did|have|has|will|would|can|could)\b/i;
/** Words that fill a pause, agree, greet or thank. */
const FILLER =
  /\b(?:yes|yeah|yep|no|nope|ok(?:ay)?|sure|right|um+|uh+|hm+|er+|well|so|oh|ah|hello|hi|hey|please|thanks?|thank you|good question|let me (?:think|see)|one (?:moment|second)|hold on|i see|exactly|correct|go ahead|of course|absolutely|fine|great|i mean|you know|like|just)\b/gi;
const DOES_NOT_KNOW =
  /\b(?:(?:i|we)(?: really)? (?:don't|don’t|do not) know|no idea|not sure|can't say|cannot say|hard to say)\b/i;

const NO_ANSWER = [
  /\b(?:i|we)(?:'d|’d| would)? (?:rather|prefer) (?:not|(?:to )?(?:discuss|talk|speak|explain|tell|say|keep))\b/i,
  /\b(?:i|we) (?:don't|don’t|do not|won't|won’t|will not) (?:want|wish|like|have|need) to (?:say|tell|answer|discuss|explain|go into|get into|talk)\b/i,
  /\b(?:i|we)(?:'m|’m| am|'re|’re| are) not (?:going|willing|allowed|comfortable|here) to\b|\bnot (?:something|anything) (?:i|we) (?:can|want)\b/i,
  /\bnone of your business\b|\b(?:that(?:'s|’s| is)|it(?:'s|’s| is)) (?:private|confidential|personal)\b/i,
  /\b(?:no|stop|enough|so many|too many|all these|these) (?:more )?(?:the )?questions?\b|\bstop asking\b|\bwhy (?:do you|are you|all) (?:need|ask|want|these)/i,
  /\b(?:i|we)(?:'ll|’ll| will)(?: only| just)? (?:tell|explain|discuss|talk|say)\b[^.?!]*\b(?:him|her|them|myself|in person|directly)\b/i,
  /\bjust (?:put|connect|transfer|get|let|give) me\b|\bnot with (?:you|a (?:machine|robot|computer))\b/i,
];

/** Whether they turned the question down instead of answering it. */
export const refusesToAnswer = (reply: string): boolean => NO_ANSWER.some((pattern) => pattern.test(reply));

const WANTS_A_PERSON =
  /\b(?:(?:can|could|may) (?:i|we)|let me|i(?:'d|’d| would)?(?: really| just)? (?:want|wanted|like|love|need|prefer|have)|just)(?: please| just| really)*(?: to)?(?: please| just)? (?:speak|talk) (?:to|with)\b|\b(?:put|patch) me (?:straight |right )?through\b|\b(?:connect|transfer) me\b|\b(?:real|actual|live) (?:person|human)\b|\bget me (?:someone|somebody|a person|a human|the \w+)\b|\bi (?:want|need) (?:a|an|the) (?:person|human|owner|boss|manager)\b|(?:^|[.!?,]\s*|\b(?:hi|hello|hey) )is \p{L}+ (?:there|in|around|available|free)(?=\W*$|[?.!,])/iu;
const WANTS_A_TIME =
  /\b(?:(?:can|could|may) (?:i|we|you)(?: just| please)?|(?:i|we)(?:'d|’d| would)(?: just| really)? (?:like|love|prefer) to|(?:i|we) (?:just )?(?:want|need) to|let's|let’s|just) (?:book|schedule|set up|arrange|find|make) (?:me |us )?(?:an? |some |the )?(?:\w+ )?(?:time|call|meeting|appointment|slot|date)\b/i;

/** Whether they ask for a person, or for a time with one. */
export const asksForSomebody = (line: string): boolean => WANTS_A_PERSON.test(line) || WANTS_A_TIME.test(line);

/** Whether `reply` answers `question`: it says something, and is not only a question back, a filler or a refusal. */
export function answers(question: string, reply: string): boolean {
  if (refusesToAnswer(reply) || DOES_NOT_KNOW.test(reply) || saysGoodbye(reply)) return false;
  if (
    YES_OR_NO.test(question) &&
    /^\W*(?:yes|yeah|yep|no|nope|not|correct|exactly|definitely|absolutely)\b/i.test(reply)
  )
    return true;
  return sentences(reply).some(
    (sentence) =>
      !sentence.endsWith('?') &&
      !asksForSomebody(sentence) &&
      /[\p{L}\p{N}]{2,}|\d/u.test(sentence.replace(FILLER, ' ').replace(/\b(?:i|we|it|the|a|an|is|and|but)\b/gi, ' ')),
  );
}

/**
 * Something is broken, somebody cannot work, or it has to be now. Wide on purpose, and not to be made longer: a wrong
 * sign only skips the questions, and what no word here says the model does, with `urgent` on its put-through.
 */
const URGENT = [
  /\b(?:urgent(?:ly)?|emergency|asap|as soon as possible|right away|right now|immediately|at once|can(?:'?t|’t|not) wait|deadline is|losing (?:money|customers|orders|clients))\b/i,
  /\b(?:not|n['’]t|stopped)\b[^.?!]{0,30}\bany ?more\b|\b(?:can(?:'?t|’t|not)|won['’]?t) (?:turn|switch|get|shut) (?:it|them|this|that) (?:off|on|out|back)\b|\b(?:is|are|got|get|stands?) stuck\b|\blost access\b/i,
  /\b(?:crash\w*|hacked|breached|outage|offline|(?:nobody|no one|none of us)\b[^.?!]{0,15}\bcan (?:\w+ )?(?:work|place|enter|get|open|order|pay|log)|not (?:been )?(?:working(?! (?:well|with|for|as|on|at|in|from|together)\b)|responding|loading|opening)|(?:doesn|don|didn|isn|aren|won|wasn|hasn|haven)['’]?t (?:work\w*(?! (?:well|with|for|as|on|at|in|from|together)\b)|open|start|load|lock|turn on|respond)|(?:does|do|did|has|have|will|is|are) not (?:work\w*(?! (?:well|with|for|as|on|at|in|from|together)\b)|open|start|load|lock|turn on|respond)|(?:has |have |just |suddenly )?stopped|(?:is|are|went|gone|completely|totally) dead|locked out|nothing(?: is|['’]s)? work(?:s|ing)|(?:shows?|get|getting|gives?) (?:an? |only )?errors?)\b/i,
  /\b(?:is|are|'s|’s|was|were|been|went|gone|goes|system|site|website|server|network|phones?|line|internet|power) (?:all |completely )?(?:down|out)\b(?! (?:to|of|for|there|here|with|about|by|from|in \d)\b)/i,
  /\b(?:nobody|no one|none of us|nothing|everybody|everyone|we|i|customers?|clients?|people|staff)\b[^.?!]{0,20}\b(?:can(?:'?t|’t|not)|unable to|not able to) (?:\w+ )?(?:work|log ?in|sign in|order|pay|open|place|reach|call|get in(?:to)?|enter|send|print|invoice|leave|access|use|check out|do anything)\b(?=[^.?!]*\b(?:any ?more|right now|at the moment|since|today|suddenly|now)\b|(?: (?:the|our|into|in|to|any|on) \w+| \w+){0,2}(?:, the\b|\W*$))/i,
  /\b(?:fire|flood\w*|leak\w*|burst|smoke|gas|explosion|accident|injured|hurt|bleeding|unconscious|ambulance|robbed|robbery|break-?in|broken into|water coming)\b(?! (?:alarms?|safety|station|doors?|insurance|protection|extinguishers?|departments?|leads?|pages?|company|supplier)\b)/i,
];
/** No sign from somebody with a new project: "our process is broken", "help us with that today" (PANT-4292). */
const URGENT_UNLESS_PROJECT = [
  /\b(?:broken?|broke)\b/i,
  /\bcan \w+ (?:come|help|call|fix it)\b[^.?!]*\b(?:today|now|tonight)\b/i,
  /\b(?:need|needs|needed|must|has to|have to|had to|want|due|by|before|until|deliver|finish|fix\w*|help|somebody|someone)\b[^.?!]{0,30}\b(?:today|tonight|this (?:morning|afternoon|evening|minute))\b/i,
];
/** "Not urgent", "no emergency": those words are no sign; the rest of the sentence may still be one. */
const NOT_URGENT =
  /\b(?:no|not|never|nothing|isn['’]?t|wasn['’]?t)(?: (?:an?|very|really|that|so|any|terribly))* (?:urgent|emergency|rush)\b/gi;

const PLAIN = new Set(
  'a an and are as at be by for has have in is it now of on or our right so that the their there they this to was we with'.split(
    ' ',
  ),
);
const contentOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !PLAIN.has(word));

/** Whether they sound urgent: the usual words, or most of the words of a sign the operator wrote. */
export function soundsUrgent(line: string, signs: readonly string[] = [], project = false): boolean {
  const usual = project ? URGENT : [...URGENT, ...URGENT_UNLESS_PROJECT];
  if (sentences(line.replace(NOT_URGENT, ' ')).some((one) => usual.some((sign) => sign.test(one)))) return true;
  if (/\b(?:not|no|isn't|isn’t|nothing)\b/i.test(line)) return false;
  const said = new Set(contentOf(line));
  return signs.some((sign) => {
    const words = contentOf(sign);
    return words.length > 0 && words.filter((word) => said.has(word)).length / words.length > 0.6;
  });
}

const KIN =
  '(?:wife|husband|girlfriend|boyfriend|mother|mum|mom|father|dad|parents?|son|daughter|brother|sister|uncle|aunt|cousin|nephew|niece|grand(?:mother|father|ma|pa|son|daughter)|family|friend|neighbou?r|colleague|landlord|landlady|roommate|flatmate|buddy|mate)';
/** Family, or somebody the operator knows: a caller who is not asked about a project. */
const KNOWS = [
  // "This is his wife", "Robin's mother here", "I am an old friend", "I'm Robin's uncle".
  new RegExp(
    `\\b(?:i am|i['’]?m|we are|we['’]?re|this is|it['’]?s|it is|here is|calling is)(?: (?:just|also))? (?:an? |his |her |their |the |\\p{L}+['’]?s )?(?:(?:old|good|close|personal|best|former|younger|older|little|big) )*(?:family )?${KIN}s?\\b(?!['’]s\\b)(?! (?:business|company|run|owned|of (?:good|a|the|our|brands)\\b))`,
    'iu',
  ),
  new RegExp(
    `\\b(?:his|her|their|(?!it['’]?s|that['’]?s)\\p{L}+['’]s) ${KIN}\\b(?=(?: here| calling| speaking|\\W*$))`,
    'iu',
  ),
  new RegExp(`\\b(?:\\p{Lu}\\p{L}+|he|she) is my (?:\\w+ )?${KIN}\\b`, 'u'),
  /\b(?:used to|i) work (?:with|for) (?:him|her|them|\p{Lu}\p{L}+)\b|\bmy \w+ works? (?:there|for you|with you)\b|\b(?:his|her) (?:partner|ex)\b|\b(?:i|we) know (?:him|her) (?:well|personally|privately)\b/iu,
  /\b(?!you\b)\p{L}+ (?:already )?knows? (?:me|us|who i am)\b/iu,
  /\b(?:he|she|they) (?:already )?(?:knows? (?:me|us|what (?:it|this) is about|who i am)|(?:asked|told) me to (?:call|ring|phone)|(?:is|are) expecting (?:me|my|us|our|this)|gave me (?:his|her|their|this|the) (?:number|card))\b/i,
  /\bwe (?:already )?know each other\b|\b(?:and i|we) (?:went to|were at|are from) (?:the same )?(?:school|college|university)\b|\b(?:it['’]?s|it is|this is|a) (?:a )?(?:private|personal)(?: (?:call|matter|thing))?(?=\W*$|[,.;])/i,
  /\b(?:i['’]?m |i am |just )?(?:returning|calling|ringing) (?:his|her|him|their) (?:missed )?(?:call|back)\b/i,
];
/** Whether they say they are family or known to the operator. */
export const knowsThem = (line: string): boolean => sentences(line).some((one) => KNOWS.some((sign) => sign.test(one)));

// ---- Where the talk stands ----

/** The most turns of theirs anybody is held for, from their first one, whatever they bring (PANT-4292). */
export const HELD_TURNS_MAX = 4;

export interface TalkAnswer {
  /** Absent: they said it without being asked. */
  question?: string;
  answer: string;
}

export interface TalkState {
  /** What they bring; undefined while they did not say. */
  kind: EnquiryKind | undefined;
  /** Real questions still to be answered before a put-through or a booking; 0 when nothing is held. */
  left: number;
  /** The real questions they answered, in order, once it was known what they bring. */
  answered: readonly TalkAnswer[];
  /** Their last line answered one. */
  justAnswered: boolean;
  /** They answered such questions about the same thing in an earlier conversation, and those count (code's word only). */
  toldBefore: boolean;
}

/** What a caller says about their work without being asked, one per thing the questions are after. */
const TELLS = [
  // How it goes today, with what makes it slow: a duration, or by hand.
  /\b(?:by hand|manual(?:ly)?|takes? (?:\p{L}+ ){0,4}?(?:\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|half|several|many|whole|all|hours|days|weeks) ?(?:\p{L}+ )?(?:minutes?|hours?|days?|weeks?|months?|day|week)?|(?:spend|lose|waste)(?:s|ing)? (?:\p{L}+ ){0,3}(?:minutes?|hours?|days?|weeks?))\b/iu,
  // How far it should move.
  /\b(?:(?:down|up|back) to|(?:cut|reduce|bring|get|lower|raise|increase|grow)(?: \p{L}+){0,4} (?:to|by|under|below|in half)|under|less than|at most|at least|no more than|should (?:be|take)|instead of|halve|double)\b[^.?!]{0,20}(?:\d|\b(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|half|percent|minutes?|hours?|days?|weeks?)\b)|\b(?:halve|double) (?:it|that|our|the)\b|\bin half\b/iu,
] as const;

const COMMON = new Set(
  'about again also because been call called calling can could does doing from good have hello help just know last like look looking make more need new now our please really said same some something speak spoke still talk talked tell thank thanks that their them there they thing think this time today want wanted was were what when which will with work working would yes yesterday you your'.split(
    ' ',
  ),
);
/** The words that say what somebody is on about, cut to their stem's length. */
const matter = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !COMMON.has(word)).map((word) => word.slice(0, 6)),
  );
const REFERS_BACK =
  /\b(?:as (?:i|we) (?:said|told|discussed|mentioned)|(?:i|we) (?:already |just )?(?:called|rang|phoned|spoke|talked|told you|explained)\b[^.?!]*\b(?:before|earlier|yesterday|already|last|this morning|about (?:it|this|that))|calling (?:back|again)|call(?:ed|ing)? you back|last time|(?:our|my) (?:last|previous|earlier) (?:call|conversation|talk))\b/i;

/** Whether this call is about what the earlier one was: they say so, or they use the same words for it. */
function sameMatter(now: string, before: string): boolean {
  if (REFERS_BACK.test(now)) return true;
  const earlier = matter(before);
  return [...matter(now)].filter((word) => earlier.has(word)).length >= 2;
}

/** A conversation as it is kept, one line per turn (`Caller: …`, `Assistant: …`), as the lines it was made of. */
export function linesOfTranscript(text: string): HistoryMessage[] {
  return text.split('\n').flatMap((line): HistoryMessage[] => {
    const said = /^(Caller|Assistant): (.+)$/.exec(line.trim());
    return said === null ? [] : [{ role: said[1] === 'Caller' ? 'party' : 'assistant', text: said[2] as string }];
  });
}

/** Lines of the same side in a row as one: live speech reports one turn in pieces. */
function exchanges(lines: readonly HistoryMessage[]): { role: HistoryMessage['role']; text: string }[] {
  const out: { role: HistoryMessage['role']; text: string }[] = [];
  for (const { role, text } of lines) {
    const last = out.at(-1);
    if (last?.role === role) last.text = `${last.text} ${text}`;
    else out.push({ role, text });
  }
  return out;
}

/** Everything read from the conversation: `lines` ends with what they said last. */
export function talkState(
  rules: Pick<HouseRules, 'questionsFirst' | 'urgent' | 'caller'>,
  lines: readonly HistoryMessage[],
  /** What the seller limits heard, where they run: somebody who sells never becomes a project. */
  brings?: HeardKind,
  /** Their last conversation, where we may remember it. */
  earlier: readonly HistoryMessage[] = [],
): TalkState {
  const answered: TalkAnswer[] = [];
  let kind: EnquiryKind | undefined;
  let running = false;
  let free = rules.caller === 'always';
  let requests = 0;
  let asked = 0;
  let justAnswered = false;
  let open: { question: string; early: boolean } | undefined;
  /** Answered before it was clear what they bring: they count only for somebody whose kind stays unclear. */
  const early: TalkAnswer[] = [];
  let said = '';
  let turns = 0;
  const told = new Set<number>();
  for (const { role, text } of exchanges(lines)) {
    if (role === 'assistant') {
      const question = leftSomething([said]) ? sentences(text).findLast(asksAboutTheirWork) : undefined;
      open = question === undefined ? undefined : { question, early: kind === undefined };
      if (open !== undefined && !open.early) asked += 1;
      continue;
    }
    justAnswered = false;
    turns += 1;
    if (knowsThem(text)) free = true;
    if (asksForSomebody(text)) requests += 1;
    if (open !== undefined) {
      if (answers(open.question, text)) {
        (open.early ? early : answered).push({ question: open.question, answer: text });
        justAnswered = !open.early;
      } else if (refusesToAnswer(text) || asksForSomebody(text)) free = true;
    }
    // What they told without being asked is not asked again; an answer to a question counts once at least.
    const fresh = TELLS.flatMap((tells, i) => (!told.has(i) && tells.test(text) ? [i] : []));
    for (const i of fresh) told.add(i);
    for (let i = justAnswered ? 1 : 0; i < fresh.length; i += 1) answered.push({ answer: text });
    if (fresh.length > 0) justAnswered = true;
    open = undefined;
    said = `${said} ${text}.`;
    const brought = kindIn(text);
    if (brought === 'running') running = true;
    else if (kind === undefined && brought !== undefined) kind = brought;
  }
  if (brings !== undefined) kind = brings === 'partner' ? 'partner' : 'other';
  else if (running && kind !== undefined && !lines.some((line) => line.role === 'party' && NEW_ONE.test(line.text)))
    kind = 'other';
  if (
    exchanges(lines).some(
      ({ role, text }) => role === 'party' && soundsUrgent(text, rules.urgent?.signs, kind === 'project'),
    )
  )
    free = true;
  if (kind === undefined) answered.push(...early);
  const needed = rules.questionsFirst?.[kind ?? 'other'] ?? 0;
  // What they answered about the same thing in an earlier conversation counts: nobody is asked all of it again.
  const before = earlier.length === 0 || needed === 0 ? undefined : talkState(rules, earlier);
  const toldBefore =
    before !== undefined &&
    before.answered.length > 0 &&
    sameMatter(said, earlier.flatMap((line) => (line.role === 'party' ? [line.text] : [])).join(' '));
  const counted = answered.length + (toldBefore ? before.answered.length : 0);
  // Asked more often than needed and still short of answers: they are not going to give them.
  if (requests >= 2 || asked > needed + 1 || turns > HELD_TURNS_MAX) free = true;
  if (saidGoodbye(lines.flatMap((line) => (line.role === 'party' ? [line.text] : [])))) free = true;
  return { kind, left: free ? 0 : Math.max(0, needed - counted), answered, justAnswered, toldBefore };
}

// ---- What the model is told ----

const TOPICS = [
  {
    about: 'what is slow, hard or costly today',
    seen: /\b(?:slow\w*|hard(?:est)?|takes?|taking|hours?|manual\w*|bottleneck|costly|stuck|difficult|problem|struggl\w+|pain|by hand)\b/i,
    ask: 'What takes the most time or trouble in it today?',
  },
  {
    about: 'which number should move, and how far',
    seen: /\b(?:numbers?|percent|metric|target|goal|how (?:much|many)|measure\w*|kpi)\b|%/i,
    ask: 'Which number would you like to see change, and by how much?',
  },
] as const;

const openTopics = (lines: readonly HistoryMessage[]) => {
  const said = lines.map((line) => line.text).join(' ');
  return TOPICS.filter((topic) => !topic.seen.test(said));
};

/** Words that ask for somebody or name the matter without saying anything about it: "a new project, put me through". */
const NO_MATTER =
  /\b(?:project|new|put|through|now|here|the|and|for|you|your|our|are|got|get|see|speak\w*|talk\w*|connect\w*|transfer\w*|person|human|some(?:one|body)|any(?:one|body)|directly|straight|right|away|immediately|discuss|regarding|quote|estimate|proposal|start\w*|idea|day|morning|afternoon|evening|name|company)\b/gi;
/** "My name is Riley Sample", "this is Riley Sample from Example Works": who they are, not what it is about. */
const WHO_THEY_ARE =
  /\b(?:[Mm]y name is|[Tt]his is|I am|I['’]m|[Ii]t['’]s) \p{Lu}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*)*(?:,? (?:from|at|with|of) \p{Lu}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*)*)?/gu;
const WHAT_IS_IT = 'What is the project about?';
/** Somebody with a project who has said nothing yet of what it is: anything more exact would be asked out of nowhere. */
const saidNothingOfIt = (lines: readonly HistoryMessage[]): boolean =>
  !lines.some(
    (line) =>
      line.role === 'party' &&
      line.text
        .replace(WHO_THEY_ARE, ' ')
        .replace(NO_MATTER, ' ')
        .toLowerCase()
        .match(/\p{L}{3,}/gu)
        ?.some((word) => !COMMON.has(word)),
  );

const MORE = 'Could you tell me a little more about it?';
const RESULT = 'What would a good result look like for you?';
/** The question said in place of a put-through that comes too early: one that was not said yet, while there is one. */
export function fallbackQuestion(kind: EnquiryKind | undefined, lines: readonly HistoryMessage[]): string {
  const all =
    kind === 'project'
      ? [...(saidNothingOfIt(lines) ? [WHAT_IS_IT] : []), ...openTopics(lines).map((topic) => topic.ask), RESULT, MORE]
      : [MORE, RESULT];
  const said = lines.map((line) => (line.role === 'assistant' ? line.text : '')).join(' ');
  return all.find((one) => !said.includes(one)) ?? (all.at(-1) as string);
}

const count = (n: number): string => (n === 1 ? 'one more real question' : `${n} more real questions`);

/** What the notice says this turn; nothing when nothing is held and nothing was just finished. */
export function talkNotice(talk: TalkState, lines: readonly HistoryMessage[]): string | undefined {
  // Said for as long as nothing was asked in this call.
  if (
    talk.toldBefore &&
    !lines.some((line) => line.role === 'assistant' && sentences(line.text).some(asksAboutTheirWork))
  )
    return `They answered questions about this in an earlier conversation. Do not ask them again: in one short question ask only whether anything changed since.${talk.left > 0 ? ' Do not put them through, offer it, or offer a time before they answered that.' : ''}`;
  if (talk.left > 0) {
    // One subject only: given two, a model reads both out as one question (first real call, 30 December).
    const next =
      talk.kind !== 'project'
        ? undefined
        : saidNothingOfIt(lines)
          ? 'what the project is about, because they have not said it'
          : openTopics(lines)[0]?.about;
    const about = next === undefined ? '' : ` The next thing to find out: ${next}. These are not words to say.`;
    return `Before you put them through or book a time, they answer ${count(talk.left)} about what they need. Ask one now, in your own words, that fits what they just said; a name, a company, a number to reach them or "is that right?" does not count.${about} One plain, short question about one thing, never two joined by "or", and no examples. Do not put them through, offer it, or offer a time yet, unless it is urgent: then put them through now, with urgent set to true.`;
  }
  if (talk.kind === 'project' && talk.justAnswered)
    return 'You know enough about their project now. In one short sentence give one idea that fits what they told you, with no price and no promise, then do what the rules call for next.';
  return undefined;
}

const TOO_EARLY =
  'You were about to put them through or book a time. That is too early, so it does not happen now: set action to null and do not say that it will. React to what they just said in a few words.';

/** The hold on an action that comes too early, or undefined when it may go on. */
export const talkHold = (talk: TalkState, lines: readonly HistoryMessage[]): GateHold | undefined =>
  talk.left === 0
    ? undefined
    : {
        type: 'hold',
        notice: `${TOO_EARLY} ${talkNotice(talk, lines)}`,
        ask: fallbackQuestion(talk.kind, lines),
      };

// ---- Offers in a reply ----

const DAY = "(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\\d{1,2}(?::\\d\\d)? ?(?:am|pm|o'clock))";
const OFFERS = [
  /\b(?:shall|should|can|may|could|let|i'll|i’ll|i will|i'm|i’m|i am|i'd|we can|we'll|want|like|happy)\b[^.?!]*\b(?:put(?:ting)? you|connect(?:ing)? you|transfer(?:ring)? you|patch(?:ing)? you)\b/i,
  /^\W*(?:putting|connecting|transferring) you\b/i,
  /\b(?:shall|should|can|may|could|let|i'll|i’ll|i will|i'd|we can|we'll|want|like|happy)\b[^.?!]*\b(?:book|schedule|set up|arrange|offer|find) (?:you |us )?(?:an? |some |the )?(?:\w+ )?(?:time|call|meeting|appointment|slot|chat)\b/i,
  new RegExp(
    `\\b(?:i have|i've got|there is|there's|we have|how about|does|would)\\b[^.?!]*\\b${DAY}\\b[^.?!]*\\b(?:free|open|available|works?|suits?)\\b|\\bhow about ${DAY}`,
    'i',
  ),
];
/** "He is away, so I can't book a time today": an honest no is no offer. */
const TURNS_DOWN =
  /\b(?:can't|can’t|cannot|can not|couldn't|couldn’t|won't|won’t|will not|(?:not|un)(?: be)? ?able to|(?:'m|’m|am|are|is) not)(?: \w+){0,4} (?:put|putting|connect|connecting|transfer|transferring|patch|book|booking|schedule|set up|arrange|offer|find)\b|\b(?:nothing|no (?:\w+ )?(?:time|slot|appointment)s?)\b[^.?!]*\b(?:free|open|available)\b/i;
/** "Before I put you through, …" asks first, which is what is wanted. */
const FIRST = /\b(?:before|first|once|after|until)\b/i;

/** "Would you like that?" right after an offer goes with it. */
const ABOUT_THE_OFFER =
  /^\W*(?:(?:would|does|do|is|will) (?:you like )?(?:that|this|it)\b[^.?!]{0,20}|how does that sound|okay)\?/i;

/** `text` without the sentences that offer to put them through or to book, and with a question left to answer. */
export function withoutOffers(text: string, ask: string): string {
  const all = text.match(/[^.!?]+[.!?]*["')\]]*\s*/g) ?? [];
  let dropped = false;
  const kept = all.filter((sentence) => {
    const offers = !FIRST.test(sentence) && !TURNS_DOWN.test(sentence) && OFFERS.some((offer) => offer.test(sentence));
    dropped = offers || (dropped && ABOUT_THE_OFFER.test(sentence));
    return !dropped;
  });
  if (kept.length === all.length) return text;
  const left = kept.join('').trim();
  return left.includes('?') ? left : `${left} ${ask}`.trim();
}

// ---- For the operator ----

const short = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** Who it was, what about, and what they answered, for the record of a put-through nobody took. Their words, quoted. */
export function notTakenNote(who: string | undefined, about: string | undefined, talk: TalkState): string {
  const parts = ['They were put through and nobody took the call.'];
  if (who) parts.push(`Name given: "${short(who, 60)}".`);
  if (about) parts.push(`About: "${short(about, 120)}".`);
  for (const { question, answer } of talk.answered.slice(0, 3))
    parts.push(
      `${question === undefined ? 'They' : `Asked "${short(question, 60)}", they`} said "${short(answer, 80)}".`,
    );
  return parts.join(' ');
}
