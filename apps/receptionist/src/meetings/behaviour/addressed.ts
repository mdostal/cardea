// Is the receptionist being spoken to (j3-meeting-screening, meetings plan 4.9)? A fixed matcher in code
// decides, never the model: in `addressed` mode nothing else that is said reaches a model at all.
//
// It is spoken to when somebody says its whole name or calls it "AI assistant", calls it by the first
// word of its name ("Hey Robin", "Robin, can you..."), or goes on talking with it within a short while
// after it answered: by answering its question, or by asking a direct question.
import { asksIfPerson } from '../companion/sit-in.js';
import { clauses, holds, plain } from './text.js';

/** How long after its own turn the receptionist takes an answer or a question as meant for it. */
export const FOLLOW_UP_MS = 20_000;

const GREETING = '(?:hey|hi|hello|ok|okay|yes|so|and|thanks|thank you|sorry|excuse me)';
/** First words of a name that are ordinary words, too. */
const ORDINARY = new Set(['the', 'and', 'for', 'our', 'your', 'front', 'desk', 'office', 'studio', 'team', 'new']);
const QUESTION =
  /^(?:(?:and|so|but|ok|okay|well|sorry|then) )*(?:who|what|when|where|why|which|whose|how|can|could|would|will|do|does|did|is|are|was|were|have|has|may|shall|should)\b/;

/** What the receptionist is called: its name, and the first word of it where that cannot be mistaken. */
function namesOf(receptionistName: string): { whole: string; first?: string } {
  const whole = plain(receptionistName);
  const first = whole.split(' ')[0] ?? '';
  return first !== whole && first.length >= 3 && !ORDINARY.has(first) ? { whole, first } : { whole };
}

/** What it is called as a form of address: its name, the first word of it, "assistant" and the like. */
export function ownNames(receptionistName: string): string[] {
  const { whole, first } = namesOf(receptionistName);
  return [whole, ...(first === undefined ? [] : [first]), 'ai assistant', 'assistant', 'robot', 'bot'].filter(
    (name) => name !== '',
  );
}

/** True when somebody calls the receptionist by name in `text`. */
export function namesReceptionist(text: string, receptionistName: string): boolean {
  const { whole, first } = namesOf(receptionistName);
  const said = plain(text);
  if (holds(said, whole) || /\bai assistant\b/.test(said)) return true;
  // One word of the name, or "assistant", is also said about other things: only as a form of address.
  const short = [...(first === undefined ? [] : [first]), 'assistant'];
  const parts = clauses(text);
  return short.some(
    (word) => parts.includes(word) || parts.some((part) => new RegExp(`^${GREETING} ${word}\\b`).test(part)),
  );
}

/** True when `text` asks something: a question mark, or a part of it that begins like a question. */
export function isDirectQuestion(text: string): boolean {
  return /[?？]\s*$/.test(text.trim()) || clauses(text).some((part) => QUESTION.test(part));
}

/** Verbs a request to do something starts with: "Restart Cardea", "Open the settings page". */
const DO_VERB =
  /^(?:(?:ok|okay|now|so|then|next|great|right|first|and) )*(?:please )?(?:restart|reopen|open|close|click|press|tap|type|enter|go|run|turn|switch|copy|paste|check|start|stop|scan|choose|pick|select|try|put|plug|unplug|sign|log|install|download|save|reload|refresh|connect|share|set|add)\b/;
/** "... and tell me when it is back", "let me know once it is done", "say done when ...". */
const REPORT_BACK =
  /\b(?:tell me|let me know|say (?:done|ok|okay|next|when)|give me a shout)\b.*\b(?:when|once|after)\b|\bsay (?:done|ok|okay|next)\b/;

/**
 * True when the receptionist's words ask somebody to do something and come back (S21, plan 9.2): "Restart Cardea
 * and tell me when it is back". Its last sentence is the request; a sentence before it may only explain.
 */
export function asksToDo(text: string): boolean {
  if (REPORT_BACK.test(plain(text))) return true;
  const sentences = text.match(/[^.!?？]+[.!?？]*/g) ?? [];
  const final = sentences.at(-1) ?? '';
  return !/[?？]\s*$/.test(final.trim()) && DO_VERB.test(plain(final));
}

const ABOUT_IT = '(?:the|this|that|your|our) (?:ai assistant|assistant|bot|robot|ai|note ?taker|machine)';
const IT_IS_ONE = new RegExp(
  `\\bis ${ABOUT_IT}(?: actually| really)? (?:an? )?(?:actual |real |live )?(?:person|human|human being|bot|robot|machine|ai)$`,
);
const WHAT_IS_IT = new RegExp(
  `^(?:(?:so|and|wait|hey|sorry|ok|okay|um|uh|hold on) )*what (?:(?:are|r) (?:you|u)|is ${ABOUT_IT})$`,
);

/** True when the assistant, the bot or the AI is spoken about: "Is the assistant recording us?" */
export const isAboutIt = (text: string): boolean => new RegExp(`\\b${ABOUT_IT}\\b`).test(plain(text));

/**
 * True when it is asked whether it is a person (PANT-4525): with its name, about "the assistant", "the bot" or "the
 * AI", or in any words when only one other person is there to ask it.
 */
export function asksWhatItIs(text: string, receptionistName: string, onlyOneThere: boolean): boolean {
  const parts = clauses(text);
  if (parts.some((part) => IT_IS_ONE.test(part))) return true;
  const addressed = onlyOneThere || namesReceptionist(text, receptionistName) || isAboutIt(text);
  if (!addressed) return false;
  if (asksIfPerson(text, receptionistName)) return true;
  const own = plain(receptionistName);
  return parts.some((part) => {
    const bare = own === '' ? part : ` ${part} `.replace(` ${own} `, ' ').trim();
    return WHAT_IS_IT.test(bare);
  });
}

/** The receptionist's last own turn: what it said, and until when an answer to it is expected. */
export interface OwnTurn {
  said: string;
  until: number;
}

/** True when `text` is meant for the receptionist. */
export function isAddressed(text: string, receptionistName: string, last: OwnTurn | undefined, now: number): boolean {
  if (namesReceptionist(text, receptionistName)) return true;
  if (last === undefined || now > last.until) return false;
  return isDirectQuestion(last.said) || isDirectQuestion(text);
}
