// What code reads in a meeting's turns and replies before anything is said (PANT-2716): fixed matchers, no
// model. A meeting is not a phone call: people speak in fragments, the captions mishear, and the
// receptionist must not run a phone script at the room. These decide what is not answered (a fragment),
// what code answers itself (a question about recording), and what is not said again (a question it
// asked in its last two turns, a request for a name it already has, a goodbye when it is not leaving).
// English, like the other fixed phrases. What is said is outside text: it is only ever compared here.
import { detectStopRequest } from '../../recording/stop-detector.js';
import { isDirectQuestion, namesReceptionist } from './addressed.js';
import { clauses, plain } from './text.js';

/** Sounds that carry no words. */
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'hmm', 'hm', 'mm', 'mhm', 'ah', 'eh', 'oh']);
/** Words an unfinished utterance trails off on ("Cool, I"). */
const TRAILING = new Set([
  'but',
  'and',
  'so',
  'or',
  'because',
  'cause',
  'if',
  'then',
  'the',
  'a',
  'an',
  'to',
  'of',
  'i',
  'im',
  'my',
  'our',
]);
/** Words a piece of a sentence starts with, cut from the rest of it ("About your name."). */
const PIECE_START = new Set([
  'about',
  'of',
  'for',
  'with',
  'to',
  'and',
  'but',
  'so',
  'or',
  'because',
  'like',
  'if',
  'from',
  'at',
  'on',
  'in',
]);
/** Fewer words than this, besides fillers, is a fragment unless it answers the receptionist's question. */
const SHORT_WORDS = 3;
/** A piece of a sentence this short, starting as one, is a fragment even as an answer. */
const PIECE_WORDS = 4;

/**
 * The closed list of words that say a requested step is done (S21, plan 9.2). After a request they are an answer,
 * never a fragment: "Restarted." after "Restart Cardea and tell me when it is back".
 */
export const DONE_WORDS: ReadonlySet<string> = new Set([
  'done',
  'ok',
  'okay',
  'restarted',
  'finished',
  'its on',
  'it is on',
  'yes',
  'next',
]);

/** True when every part of what was said, fillers aside, is a done word: "Done.", "Okay, restarted." */
export function saysDone(text: string): boolean {
  const parts = clauses(text)
    .map((part) =>
      part
        .split(' ')
        .filter((word) => !FILLERS.has(word))
        .join(' '),
    )
    .filter((part) => part !== '');
  return parts.length > 0 && parts.every((part) => DONE_WORDS.has(part));
}

export interface FragmentContext {
  receptionistName: string;
  /**
   * What the receptionist asked, or asked somebody to do, and is still waiting for an answer to; undefined when it
   * waits for nothing.
   */
  asked: string | undefined;
}

/**
 * True when what was heard is a fragment that gets no reply of its own: only fillers, an utterance that
 * trails off ("..., but uh."), a piece cut from a sentence that adds nothing to what the receptionist asked
 * ("About your name." after "May I have your name?"), or a few words that answer nothing. A question, and
 * anything that calls the receptionist by name, is never one.
 */
export function isFragment(text: string, { receptionistName, asked }: FragmentContext): boolean {
  const words = plain(text).split(' ').filter(Boolean);
  const content = words.filter((word) => !FILLERS.has(word));
  if (content.length === 0) return true;
  const last = words.at(-1) ?? '';
  if (FILLERS.has(last)) return true;
  // A finished sentence may end on such a word: "Could we talk to them then?", "I think so." (PANT-3314).
  const finished = content.length >= SHORT_WORDS && /[.?!？！。]\s*$/.test(text.trim()) && !/(?:\.\.|…)\s*$/.test(text);
  if (TRAILING.has(last) && !finished) return true;
  if (namesReceptionist(text, receptionistName)) return false;
  if (asked !== undefined && saysDone(text)) return false;
  if (PIECE_START.has(content[0] ?? '') && content.length <= PIECE_WORDS && !/[?？]\s*$/.test(text.trim())) {
    // "From Riley Sample." answers "Who is it from?"; "About your name." only echoes the question.
    const question = new Set(plain(asked ?? '').split(' '));
    return asked === undefined || content.slice(1).every((word) => question.has(word));
  }
  if (isDirectQuestion(text)) return false;
  return content.length < SHORT_WORDS && asked === undefined;
}

/** "Stop.", "wait a second", "sorry": said to somebody who is talking, so that they stop. */
const HALT = /\b(?:stop|wait|hold|pause|enough|quiet|no|nope|sorry|excuse)\b/;

/** True when a few words ask whoever is talking to stop, although they get no reply of their own. */
export const asksToHalt = (text: string): boolean => HALT.test(plain(text));

const RECORD = /\b(?:record|records|recorded|recording|recordings|tape|taping)\b/;
/** A request to record: "record our voices", "please start recording", "I want you to record this". */
const RECORD_REQUEST =
  /^(?:(?:please|so|and|ok|okay|hey|now|then|also|just|can you|could you|would you|will you|(?:i|we) (?:want|need|would like|d like) you to|(?:id|wed) like you to) )*(?:please )?(?:record|start recording|keep recording|begin recording|turn on (?:the )?recording|switch on (?:the )?recording|tape)\b/;
/** "stop recording", "don't record": the recording's own detector handles these. */
const STOP_OR_NOT =
  /\b(?:stop|end|cease|quit|halt|disable|turn off|switch off|shut off)\b.*\brecord|\b(?:do not|dont|never|not) record/;

/** A question about recording: "are you recording", "is this being recorded", "will you record us". */
const RECORD_QUESTION =
  /^(?:(?:and|so|but|ok|okay|well|sorry|then|hey) )*(?:are|is|will|would|can|could|do|does|did|have|has|were|was)\b.*\b(?:you|this|meeting|call|us|our|conversation|being)\b/;

/** The finished recording changing hands: "did you send me the recording?", "can we get a copy of the recording?". */
const THE_RECORDING = String.raw`\b(?:(?:the|that|this|your|our|a|any) (?:\w+ )?recording|recordings|(?:what|everything|whatever) (?:\w+ ){0,2}record(?:ed)?)\b`;
const RECORDING_HANDED_OVER = new RegExp(
  String.raw`\b(?:send|sending|sent|share|sharing|shared|email|emailed|mail|mailed|forward|forwarded|get|getting|got|receive|received|give|gave|download|copy|link|(?:i|we) have|see|watch|hear|listen to)\b.*${THE_RECORDING}|${THE_RECORDING}.*\b(?:sent|send|shared|share|emailed|email|mailed|forwarded|available|ready|link|copy)\b`,
);
const RECORDED_WHAT =
  '(?:i|you|we|they|this|that|it|everything|everyone|somebody|someone|anybody|anyone|the (?:call|meeting|conversation|audio|sound|video)|(?:this|our|my) (?!(?:last|previous|earlier)\\b)\\w+)';
const RECORDS =
  '(?: (?:all|already|also|still|now|currently|actually|really|even|going to|be|being|get|getting))* (?:record|recorded|recording|taped|taping)\\b(?! (?:be|being|going|sent|shared|uploaded|available|ready|out))';
/** Whether it records, asked in so many words. It wins over anything else said beside it. */
const RECORDS_NOW = new RegExp(
  `\\b(?:are|is|am|were|was|will|do|does) ${RECORDED_WHAT}${RECORDS}|\\brecording (?:is |already )*(?:running|on|active|going)\\b`,
);
/** The same told and then asked: "this is being recorded, right?", "you're recording this, aren't you?". */
const RECORDS_TOLD = new RegExp(
  `\\b(?:youre|were|theyre|its|thats|${RECORDED_WHAT} (?:is|are|am|will|gets?|was|were))${RECORDS}(?! (?:in (?:our|my|your)|(?:a|an|the|our|my|your|some) (?!(?:call|meeting|conversation|session|audio|sound|video)\\b)\\w+)\\b)`,
);
const TAG =
  /^(?:(?:so|or|and) )?(?:right|correct|yes|yeah|no|not|or not|ok|okay|huh|true|(?:is|isnt|are|arent|am|will|wont|does|doesnt|do|dont) (?:it|you|we|they|i|this|that)(?: not)?|(?:is|isnt) (?:that|this|it) (?:right|correct|so|true)|am i right)$/;

/** "I think the recording is on": told, not asked. */
const TELLS = /^(?:\w+ )?(?:i|we) (?:think|see|know|believe|guess|noticed|heard)\b/;
/** Another meeting, or where the finished recording is: not whether this one is recorded. */
const OTHER_RECORDING =
  /^(?:(?:and|so|but|ok|okay) )*where\b|\b(?:last|previous|earlier|yesterdays?) (?:\w+ )?(?:meeting|call|one|time|conversation)\b|\b(?:upload|uploaded|saved|stored|delete|deleted)\b|\b(?:did|have|has)\b.*\b(?:save|store)\b/;

/**
 * True when somebody asks the receptionist to record, or whether it records. Asking for the finished
 * recording is another question: a fixed "yes, it is being recorded" would say that it was sent. Code answers it from the
 * setting. The asking part must be about recording: "I think the recording has started, can you hear me?"
 * is not.
 */
export function asksAboutRecording(text: string): boolean {
  const said = plain(text);
  if (!RECORD.test(said) || STOP_OR_NOT.test(said) || detectStopRequest(text)) return false;
  const all = clauses(text);
  const asking = /[?？]/.test(text);
  const asked = all.some(
    (part, i) =>
      (RECORDS_NOW.test(part) && (asking || RECORD_QUESTION.test(part)) && !TELLS.test(part)) ||
      (asking && RECORDS_TOLD.test(part) && TAG.test(all[i + 1] ?? '')),
  );
  if (asked) return true;
  const about = all.filter((part) => RECORD.test(part) && !OTHER_RECORDING.test(part));
  const parts = about.filter((part) => !RECORDING_HANDED_OVER.test(part));
  if (parts.some((part) => RECORD_REQUEST.test(part) || RECORD_QUESTION.test(part))) return true;
  // "Recording?" alone, or a last part about recording that ends with a question mark.
  return /[?？]\s*$/.test(text.trim()) && parts.includes(all.at(-1) ?? '');
}

/** The sentences of a reply, each with its own punctuation. */
export function sentencesOf(text: string): string[] {
  return (text.match(/[^.!?？]+[.!?？]*/g) ?? []).map((part) => part.trim()).filter((part) => part !== '');
}

export const isQuestion = (sentence: string): boolean => /[?？]\s*$/.test(sentence);

const NAME_ASK =
  /\b(?:your name|your names|names of|whos? (?:is )?(?:this|speaking|here|there|calling|on the call|in the meeting)|who (?:am i|i am) (?:speaking|talking) (?:with|to)|whom am i|who are you|introduce yourself|introduce yourselves|catch your name|name please|may i ask who|could i ask who|can i ask who|spell (?:your|that|the) name)\b/;

/** True when a sentence the receptionist would say asks for somebody's name. */
export const asksForName = (sentence: string): boolean => NAME_ASK.test(plain(sentence));

/** A sentence that only gives back what was heard: "I hear you want...", "So you need...", "You asked about...". */
const ECHO =
  /^(?:[\p{L}'’-]+(?: it| you)?, )*(?:i (?:hear|understand|gather)(?: that)? (?:you|your)\b|(?:it )?sounds like you\b|so,? you (?:want|need|have|said|mentioned|are looking|would like)\b|you (?:asked|are asking|were asking|want to know|would like to know)\b)/iu;
/** What such a sentence goes on to say for itself: "..., but we can help with that." */
const ECHO_THEN = /^.*?,? (?:but|and|so) ((?:i|we|our)\b.*)$/i;

/**
 * What a sentence says besides giving back what was heard (PANT-3281): the sentence itself, the part after the
 * echo, or nothing. A question is never an echo: "So you need it by Friday?" checks something.
 */
export function withoutEcho(sentence: string): string {
  if (asks(sentence) || !ECHO.test(sentence)) return sentence;
  const rest = ECHO_THEN.exec(sentence)?.[1] ?? '';
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** "What did I say?", "Can you read that back?": then giving back what was heard is the answer. */
export const asksForRecall = (text: string): boolean =>
  /\b(?:repeat|recap|back to me|remind me|remember|noted|note down|written down|what did (?:i|we)|did (?:i|we) (?:say|tell)|(?:have|got) (?:all )?my)\b/.test(
    plain(text),
  );

const CANNOT =
  /\b(?:i|we) (?:do not|dont|cannot|cant|can not|am unable|am not able|am not sure|have no)\b.*\b(?:know|information|help|do that|do this|share|provide|tell|answer|details|end|sure)\b/;
const STILL_HERE = /\b(?:still here|right here|here listening|here to help)\b/;
const SORRY = /^(?:(?:i am|im) )?(?:very |so )?sorry$/;

/** True when a sentence leads nowhere: it cannot, it does not know, or it is still there. */
export function isDeadEnd(sentence: string): boolean {
  const said = plain(sentence);
  if (SORRY.test(said) || STILL_HERE.test(said)) return true;
  // "..., but I can take a message" goes somewhere.
  return CANNOT.test(said) && !/\b(?:i|we) can\b(?! not)/.test(said);
}

const FAREWELL =
  /\b(?:goodbye|good bye|bye|bye bye|farewell|thank you for calling|thanks for calling|have a (?:good|great|nice|lovely) (?:day|meeting|one|rest of your day|afternoon|evening))\b/;

/** True when a sentence takes leave: said where the receptionist is not leaving, it would be untrue. */
export const isFarewell = (sentence: string): boolean => FAREWELL.test(plain(sentence));

/** True when two questions ask the same: the same words, or both asking for a name. */
export function sameQuestion(a: string, b: string): boolean {
  const left = plain(a);
  const right = plain(b);
  if (left === right) return true;
  if (asksForName(a) && asksForName(b)) return true;
  const words = (text: string) => new Set(text.split(' ').filter((word) => word.length > 2));
  const one = words(left);
  const two = words(right);
  if (one.size === 0 || two.size === 0) return false;
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared / new Set([...one, ...two]).size >= 0.8;
}

/** The longest name the receptionist reads back, in characters and in words. */
const NAME_MAX_CHARS = 60;
const NAME_MAX_WORDS = 4;

/**
 * The name as it may be read back: letters, spaces, hyphens, apostrophes and dots only, at most four
 * words. Anything else is not read back, so a "name" cannot make the receptionist say something else.
 */
export function readableName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(/\s+/g, ' ').trim();
  if (name === '' || name.length > NAME_MAX_CHARS || name.split(' ').length > NAME_MAX_WORDS) return undefined;
  return /^\p{L}[\p{L}\p{M}' .-]*$/u.test(name) ? name : undefined;
}

/** "No, ...": the answer to the read-back says it was wrong. */
const DENIES =
  /^(?:no|nope|nah|not quite|not really|wrong|thats wrong|that s wrong|thats not right|that is not right)\b/;

/** True when the answer to "Did I get that right?" says no; the correction may come with it or next. */
export const deniesName = (text: string): boolean => DENIES.test(plain(text));

/** A sentence that asks for something, with a question mark or without one ("Please tell me your name."). */
export const asks = (sentence: string): boolean =>
  isQuestion(sentence) || /\b(?:tell me|may i|could you|can you|please|let me know)\b/.test(plain(sentence));

const GREETING =
  /^(?:hello|hi|hey|hiya|greetings|good (?:morning|afternoon|evening|day))(?: there| again| everyone| all)?\b/;
/** A generic first question, said by somebody who has not been told anything yet. */
const OPENER =
  /^(?:(?:so|and|now) )?(?:how (?:can|may|could) i (?:help|assist)(?: you)?(?: today)?|what can i (?:do for|help) you(?: with)?(?: today)?|how can i be of (?:help|assistance)(?: today)?)$/;

/**
 * True when a sentence of a reply introduces the receptionist again (PANT-3314): a greeting ("Hello!"), saying
 * who it is ("This is Ava, an AI assistant ...") or a first question ("How can I help you today?"). Its opening
 * line did all of that already, so in the middle of a conversation it is a restart.
 */
/** True when words open with a greeting: "Hi, this is Riley", "Good morning, who is this?". */
export const greets = (text: string): boolean => GREETING.test(plain(text));

/** True for a short greeting on its own: "Hello!", "Good morning." */
export function greetsOnly(sentence: string): boolean {
  const said = plain(sentence);
  return GREETING.test(said) && said.split(' ').filter(Boolean).length <= 4;
}

export function reintroduces(sentence: string, receptionistName: string): boolean {
  const said = plain(sentence);
  if (greetsOnly(sentence)) return true;
  if (OPENER.test(said)) return true;
  const name = plain(receptionistName);
  if (name === '') return false;
  return new RegExp(`^(?:(?:hello|hi|hey) )?(?:this is|i am|im|my name is|it is|its) ${name}\\b`).test(said);
}

/** A question that offers a reason for being there: "Do you need help with software?", "Is this about a job?". */
const PROBES_WANT =
  /^(?:(?:so|and|ok|okay|great|then) )*(?:(?:do|does|did) (?:you|they|he|she|your \w+) (?:need|want|require|have a need)|(?:are|is|were) (?:you|they|he|she) (?:looking for|interested in|after|in need of|hoping for|seeking)|would (?:you|they) like (?:help|support|assistance|some help|us|me)|(?:can|could|may) (?:i|we) help you with|(?:is|was) (?:this|it|that) (?:about|regarding|for)|are you (?:calling|here) (?:about|for|regarding))\b/;

/** True when a sentence of a reply asks whether somebody wants one of the things it could help with. */
export const probesWant = (sentence: string): boolean => isQuestion(sentence) && PROBES_WANT.test(plain(sentence));

const STATES_WANT =
  /\b(?:(?:i|we|they|he|she)(?: were| was| are| am| had| really| just)? (?:hope|hoped|hoping|want|wanted|wanting|need|needed|would like|d like|wish|wished|came to|are looking for|were looking for|was looking for|am looking for|looking for)|(?:the )?reason (?:is|was|for)|(?:im|i am|we are|were) (?:here|calling) (?:about|to|for|regarding)|(?:its|it is|this is) about)\b/;

/**
 * True when somebody said what they are there for (PANT-3314): "we hoped he would send us some work". A question
 * that offers them a reason after that is not asked: the purpose in the settings is not a checklist.
 */
export const statesWant = (text: string): boolean => STATES_WANT.test(plain(text));

const NOTED =
  /\b(?:(?:i|we)(?: have| ve|ve)? (?:noted|made a note|taken (?:a )?note|got (?:that|those|it|your \w+) (?:noted|down))|noted (?:your|that|those|it|the)|(?:i|ive|i have) (?:written|put) (?:that|it|those) down)\b/;

/** True when a sentence of a reply says that something was noted: worth saying once per new fact (PANT-3314). */
export const saysNoted = (sentence: string): boolean => NOTED.test(plain(sentence));

const LEAVING_NOW =
  /\b(?:i am|im|i will be|ill be|i will|ill) (?:be )?(?:leaving|leave|going to leave|dropping off|hanging up)\b/;

/** True when a sentence of a reply says it is leaving; where it is not, that is untrue and cold (PANT-3314). */
export const saysLeaving = (sentence: string): boolean => LEAVING_NOW.test(plain(sentence));

/** The parts of a goodbye: thanks, a farewell and the small words around them. */
const GOODBYE_PART =
  /^(?:(?:ok|okay|alright|all right|right|well|great|cool|so|perfect|lovely|wonderful|good|yes|yeah|sure|anyway|then|bye now) )*(?:thank you(?: (?:so|very) much)?(?: for (?:your|the) (?:time|help))?|thanks(?: (?:a lot|so much|very much))?(?: for (?:your|the) (?:time|help))?|cheers|bye(?: bye| now)?|goodbye|good bye|farewell|see you(?: later| soon)?|see ya|talk (?:to you )?(?:soon|later)|take care|have a (?:good|great|nice|lovely) (?:day|one|evening|weekend|afternoon)|thats (?:all|it)(?: for now)?|that is (?:all|it)(?: for now)?|nice (?:talking|speaking|meeting|chatting)(?: (?:to|with))?(?: you)?|(?:ok|okay|alright|great|cool|perfect|lovely|wonderful|good|yes|yeah|sure)|(?:i|we) (?:have to|need to|must|gotta|will|ll) (?:go|run|drop off|head off|leave)(?: now)?)(?: \w+)?$/;
const FAREWELL_WORD = /\b(?:bye|goodbye|farewell|see you|see ya|talk (?:to you )?(?:soon|later)|take care|have a)\b/;

/**
 * True when what somebody said is only a goodbye (PANT-3314): "Thanks, bye", "OK, great, talk soon". Every part
 * is thanks or a farewell, at least one is a farewell, and nothing is asked. It is answered with a short thanks
 * and goodbye, never a cold "I am leaving now".
 */
export function saysGoodbye(text: string): boolean {
  if (/[?？]\s*$/.test(text.trim())) return false;
  const parts = clauses(text);
  if (parts.length === 0 || !parts.some((part) => FAREWELL_WORD.test(part))) return false;
  return parts.every((part) => GOODBYE_PART.test(part));
}

const CONTACT_WANTED =
  /\b(?:(?:phone|callback|contact|mobile|cell|best) (?:phone )?number|number (?:to|for|where)|(?:e ?mail|email) address|contact details|(?:reach|call|contact) you)\b/;
const TAKES_MESSAGE = String.raw`(?:leave|take|pass|relay|write|give)(?: (?:down|on|along|him|her|them))?(?: (?:a|any|your|the|this|that|some))?(?: (?:short|quick|specific|\w+ing))? messages?\b`;
const PASSES_ON = String.raw`(?:pass|relay)(?: (?!you\b)\w+){0,3} (?:along|on)\b|note(?: (?:that|this|it|anything|something|any \w+))?(?: down)?(?: for \w+)?$`;
const MESSAGE_OFFER = new RegExp(
  String.raw`\b(?:youd?(?: (?:would|also|still|just|may|might))* (?:like|want|care|wish) (?:me )?to|(?:shall|should|can|could|may) i|i (?:can|could|should|may)|me to) (?:${TAKES_MESSAGE}|${PASSES_ON})|\bmessages?\b.* (?:i can|i could|me to|like to|want to) (?:pass|take|leave|relay)\b`,
);

const offersMessage = (sentence: string): boolean => isQuestion(sentence) && MESSAGE_OFFER.test(plain(sentence));

/** True when a line the receptionist said asked how to reach somebody, or offered to take a message. */
export const askedForContact = (line: string): boolean =>
  sentencesOf(line).some((one) => offersMessage(one) || (isQuestion(one) && CONTACT_WANTED.test(plain(one))));

/** What the model is told once it asked: in a meeting nobody is asked for their number after every answer (PANT-4802). */
export const CONTACT_ASKED_NOTICE =
  'You already asked how to reach them, or offered to take a message. Do not do either again, whatever they answered, unless they say that they need to be called today and gave no number. After you say no to something, stop there or go on to what is still open.';

/** What a sentence asks or says before its offer: "What do you charge, and would you like to leave a message?". */
function besideOffer(sentence: string): string[] {
  const at = sentence.search(
    /,? (?:and|but|or|so),? (?=(?:would|do|shall|should|can|could|may|is) (?:you|i|there)\b)/i,
  );
  const before = at > 0 ? sentence.slice(0, at) : '';
  if (before === '') return [];
  const asks =
    /^(?:\w+, )?(?:what|which|who|whose|how|when|where|why|do|does|did|is|are|can|could|would|will|have|has)\b/i;
  const one = `${before}${asks.test(before) ? '?' : '.'}`;
  return offersMessage(one) ? [] : [one];
}

/**
 * A meeting's reply without the offer to take a message, once that was offered (PANT-4802): the model adds it to every
 * refusal. A reply that is nothing else stays as it is.
 */
export function withoutRepeatedOffer(text: string, said: readonly string[]): string {
  if (!said.some((line) => sentencesOf(line).some(offersMessage))) return text;
  const all = text.split(/(?<=[.!?？])\s+/);
  const kept = all.flatMap((sentence) => (offersMessage(sentence) ? besideOffer(sentence) : [sentence]));
  return kept.length === 0 || !all.some(offersMessage) ? text : kept.join(' ');
}
