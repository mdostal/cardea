// A real talk before the put-through (PANT-4292). A caller who brings a new project was put through, or offered a time,
// after one line. Code now holds putting through and booking until they answered a set number of real questions
// (`house_rules.questions_first_<kind>`). It decides only when, never who: the action gate (gate.ts) still says whether
// a caller may be put through at all, and runs first.
//
// Everything is read from the conversation as it stands, so an early model call, a retry and a repeated turn all see the
// same thing. Their words are read here and go nowhere: the notice for the model is fixed text with a count in it.
//
// Not held up: somebody urgent, somebody on the always-through list, somebody who asks for a person or a time a second
// time, and somebody who will not answer. Nobody is held up more often than one time over the number of questions, so
// this can never loop.
import { type GateHold, type HistoryMessage, saysGoodbye } from '@cardea/conversation';
import type { EnquiryKind, HeardKind, HouseRules } from '../contracts/index.js';
import { leftSomething } from './something-left.js';

export const ENQUIRY_KINDS = ['project', 'job', 'partner', 'other'] as const satisfies readonly EnquiryKind[];

const sentences = (text: string): string[] =>
  (text.match(/[^.!?]+[.!?]*/g) ?? []).map((sentence) => sentence.trim()).filter(Boolean);

// ---- What they bring ----

const WANTS =
  /\b(?:(?:we|i)(?:'d|’d| would)?(?: really| also| just)? (?:need|want|like|plan|hope|could use)|(?:we|i)(?:'re|’re| are|'m|’m| am) (?:looking|hoping|planning|trying|thinking)|looking (?:for|to|into)|(?:can|could|would|do) you(?: guys| maybe| also)? (?:help|build|make|do|design|develop|automate|offer)|help (?:us|me|with|to|optimi[sz]ing|improving|building|automating)|(?:hire|work with) (?:you|someone|somebody|an? \w+))\b/i;
const WORK =
  /\b(?:optimi[sz]\w*|improv\w+|automat\w+|streamlin\w+|speed(?:ing)? up|build(?:ing)?|develop\w*|redesign\w*|design\w*|migrat\w+|integrat\w+|implement\w*|moderni[sz]\w*|digiti[sz]\w*|consult\w*|(?<!your )(?:web ?site|app|software|system|process(?:es)?|workflows?|online shop|web ?shop|platform|strategy))\b/i;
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

/** The kind one line of theirs says, if it says one. */
function kindIn(line: string): EnquiryKind | 'running' | undefined {
  const fresh = NEW_ONE.test(line);
  if (RUNNING.test(line) && !fresh) return 'running';
  for (const sentence of sentences(line)) {
    if (JOB.test(sentence) && !HAS_PROJECT.test(sentence)) return 'job';
    if (PARTNER.test(sentence)) return 'partner';
    if (SELLS.test(sentence)) return 'other';
    if (HAS_PROJECT.test(sentence) || QUOTE.test(sentence) || (WANTS.test(sentence) && WORK.test(sentence)))
      return 'project';
  }
  return undefined;
}

// ---- Questions and answers ----

/** Asked of everybody, or about the call itself: no question about what they need. */
const ROUTINE = [
  /\b(?:your|the|full|last|first|sur|a) ?names?\b|\bwho (?:am i|is this|is calling|are you|do i have)\b|\bspell\b/i,
  /\b(?:what|which) (?:company|business|firm|organi[sz]ation)\b|\bname of (?:the|your)\b|\bcalling from\b|\bwho are you with\b/i,
  /\b(?:your|best|good) (?:e-?mail|phone|telephone|mobile)\b|\b(?:e-?mail|phone|telephone|mobile|call ?back|contact) (?:address|number|details?)\b|\breach you\b|\bget back to you\b|\b(?:best|good|right|your|that|this) (?:\w+ )?number (?:to|for|is|you)\b|\b(?:your|what) number\b(?! (?:should|do you want|would you like|matters|needs|are you))|\bcall you (?:back|on|at)\b/i,
  /\b(?:is|was|did i get|have i got|do i have) (?:that|this|it)(?: all)? (?:right|correct)\b|\b(?:right|correct|yes)\?$/i,
  /\bhow (?:can|may|could) (?:i|we) (?:help|assist)\b|\bwhat can (?:i|we) do\b|\bwhat brings you\b|\b(?:what|which) (?:is|'s|’s|are)? ?(?:this|the|your|it) ?(?:call|enquiry|matter)?(?: is)? ?(?:about|regarding|concerning)\b|\bwhat(?:'s| is|’s) (?:it|this|that) (?:about|regarding|for)\b|\bcalling about\b|\breason for\b/i,
  /\b(?:anything|something|what) else\b/i,
  /\b(?:shall|should|may|can|could) i\b|\b(?:would|do) you (?:like|want|prefer) (?:to (?:speak|talk|book|leave|schedule|wait|be (?:put|connected|transferred))|me to|a (?:call|time|meeting|message))\b|\bwant me to\b/i,
  /\b(?:what|which) (?:day|time|date|slot)s? (?:works?|suits?|would|is (?:best|good)|do you|should|are you)\b|\bwhen (?:are you (?:free|available)|works|suits|can you (?:talk|meet|speak))\b|\b(?:does|would|is|how about|what about)\b[^?]*\b(?:tomorrow|morning|afternoon|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b[^?]*\b(?:works?|suits?|good|ok(?:ay)?|free|better)\b/i,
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

const URGENT =
  /\b(?:emergency|outage|as soon as possible|asap|can(?:'t|’t|not) wait|stopped working|deadline is (?:today|tonight|tomorrow)|due today)\b|\bneed (?:\w+ ){1,3}(?:right away|right now|immediately)\b|\b(?:systems?|(?:web ?)?sites?|servers?|network|phones?|apps?|shop|everything|it|line)(?:'s|’s| is| are| went| has gone)(?: completely| all)? (?:down|offline)\b(?! to)|\b(?:systems?|(?:web ?)?sites?|servers?|network|phones?|apps?|shop|everything|line)(?: is| are)?(?: not|n't|n’t) working\b(?! (?:well|with|for|as))|\bnothing works\b|(?<!\b(?:not|no|isn't|isn’t|nothing|never|that|too|very)(?: \w+)? )\burgent(?:ly)?\b|(?<!not )\bvery urgent\b/i;
const PLAIN = new Set(
  'a an and are as at be by for has have in is it now of on or our right so that the their there they this to was we with'.split(
    ' ',
  ),
);
const contentOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !PLAIN.has(word));

/** Whether they sound urgent: the usual words, or most of the words of a sign the operator wrote. */
export function soundsUrgent(line: string, signs: readonly string[] = []): boolean {
  if (URGENT.test(line)) return true;
  if (/\b(?:not|no|isn't|isn’t|nothing)\b/i.test(line)) return false;
  const said = new Set(contentOf(line));
  return signs.some((sign) => {
    const words = contentOf(sign);
    return words.length > 0 && words.filter((word) => said.has(word)).length / words.length > 0.6;
  });
}

// ---- Where the talk stands ----

export interface TalkAnswer {
  question: string;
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
  for (const { role, text } of exchanges(lines)) {
    if (role === 'assistant') {
      const question = leftSomething([said]) ? sentences(text).findLast(asksAboutTheirWork) : undefined;
      open = question === undefined ? undefined : { question, early: kind === undefined };
      if (open !== undefined && !open.early) asked += 1;
      continue;
    }
    justAnswered = false;
    if (soundsUrgent(text, rules.urgent?.signs)) free = true;
    if (asksForSomebody(text)) requests += 1;
    if (open !== undefined) {
      if (answers(open.question, text)) {
        (open.early ? early : answered).push({ question: open.question, answer: text });
        justAnswered = !open.early;
      } else if (refusesToAnswer(text) || asksForSomebody(text)) free = true;
    }
    open = undefined;
    said = `${said} ${text}.`;
    const brought = kindIn(text);
    if (brought === 'running') running = true;
    else if (kind === undefined && brought !== undefined) kind = brought;
  }
  if (brings !== undefined) kind = brings === 'partner' ? 'partner' : 'other';
  else if (running && kind !== undefined && !lines.some((line) => line.role === 'party' && NEW_ONE.test(line.text)))
    kind = 'other';
  if (kind === undefined) answered.push(...early);
  const needed = rules.questionsFirst?.[kind ?? 'other'] ?? 0;
  // Asked more often than needed and still short of answers: they are not going to give them.
  if (requests >= 2 || asked > needed + 1 || saysGoodbye(lines.at(-1)?.text ?? '')) free = true;
  return { kind, left: free ? 0 : Math.max(0, needed - answered.length), answered, justAnswered };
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

/** The question of last resort, when the model gives none: never the first choice. */
export const fallbackQuestion = (kind: EnquiryKind | undefined, lines: readonly HistoryMessage[]): string =>
  kind === 'project'
    ? (openTopics(lines)[0]?.ask ?? 'What would a good result look like for you?')
    : 'Could you tell me a little more about it?';

const count = (n: number): string => (n === 1 ? 'one more real question' : `${n} more real questions`);

/** What the notice says this turn; nothing when nothing is held and nothing was just finished. */
export function talkNotice(talk: TalkState, lines: readonly HistoryMessage[]): string | undefined {
  if (talk.left > 0) {
    const topics = talk.kind === 'project' ? openTopics(lines).map((topic) => topic.about) : [];
    const about = topics.length === 0 ? '' : ` Not talked about yet: ${topics.join('; ')}.`;
    return `Before you put them through or book a time, they answer ${count(talk.left)} about what they need. Ask one now, in your own words, that fits what they just said; a name, a company, a number to reach them or "is that right?" does not count.${about} One question at a time. Do not put them through, offer it, or offer a time yet.`;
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
    const offers = !FIRST.test(sentence) && OFFERS.some((offer) => offer.test(sentence));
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
    parts.push(`Asked "${short(question, 60)}", they said "${short(answer, 80)}".`);
  return parts.join(' ');
}
