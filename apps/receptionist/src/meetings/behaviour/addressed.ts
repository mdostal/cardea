// Is the receptionist being spoken to (j3-meeting-screening, meetings plan 4.9)? A fixed matcher in code
// decides, never the model: in `addressed` mode nothing else that is said reaches a model at all.
//
// It is spoken to when somebody says its whole name or calls it "AI assistant", calls it by the first
// word of its name ("Hey Robin", "Robin, can you..."), or goes on talking with it within a short while
// after it answered: by answering its question, or by asking a direct question.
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
