// How often each screening question was asked in one conversation (PANT-3001, D38 layer two). A caller who
// is asking their own questions heard the same screening question after every answer, because the rules say
// to go on with the screening after answering. Code now counts what the receptionist asked and holds the line:
//
// - a question still without an answer is asked at most `ASK_LIMIT` times in a conversation; after that it is
//   let go, and the receptionist takes a message with what it knows;
// - an optional question is asked once;
// - once asked, it is not asked again in a reply that answers the caller while the caller is still asking;
// - a question answered by what the receptionist already holds about the caller (`known`) is not asked.
//
// The model is told this in the progress notice, by question id only, and code takes a sentence that asks
// such a question out of the reply anyway. Nothing the caller said reaches the notice.
import type { ScreeningConfig } from '../contracts/index.js';
import { type AnswerKind, answerKind } from './answer-shape.js';
import { sanitiseFacts } from './gate.js';
import { notHeard, spokenName } from './spoken-name.js';

/** The most times one screening question is asked in a conversation. */
export const ASK_LIMIT = 2;

/** An optional question is asked once: no answer is an answer (PANT-3628). */
const limitOf = (question: { required: boolean }): number => (question.required ? ASK_LIMIT : 1);

/** What is said when every sentence of a reply was held back and no question may be asked: the way to a message. */
export const PASS_ON_LINE = 'What would you like me to pass on, and how can we reach you?';

/** Words that say what a question of each kind asks for, in the receptionist's own question. */
const ASKS_FOR: Readonly<Record<Exclude<AnswerKind, 'other'>, RegExp>> = Object.freeze({
  name: /\b(name|who (am i|is this|is calling|are you)|who'?s (this|calling)|speaking (with|to))\b/i,
  company:
    /\b(company|companies|organi[sz]ation|business|firm|employer|calling from|work (for|at|with)|with which|who are you with|represent)\b/i,
  purpose:
    /\b(what('?s| is) (the call|this|it) (about|regarding|for)|reason|purpose|calling (about|regarding)|help you with|what can i do for you)\b/i,
});

/** Words of an operator's own question that say nothing about what it asks for. */
const PLAIN = new Set(
  'a about am an and any are as at be by can could do does for from have how i if in is it may me might my of on or our please so tell that the this to us was we what when where which who why will with would you your'.split(
    ' ',
  ),
);

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 2 && !PLAIN.has(word));

/** Whether one sentence of a reply asks the question. */
export function asksFor(question: { id: string; ask: string }, sentence: string): boolean {
  if (!sentence.includes('?')) return false;
  const kind = answerKind(question);
  if (kind !== 'other') return ASKS_FOR[kind].test(sentence);
  const own = new Set(wordsOf(question.ask));
  return own.size > 0 && wordsOf(sentence).some((word) => own.has(word));
}

/** Whether the caller is asking something this turn: a question mark, or a sentence that opens like a question. */
export function isAsking(party: string): boolean {
  return (
    party.includes('?') ||
    /(^|[.!]\s+)(what|how|who|when|where|why|which|do|does|did|can|could|is|are|will|would|should)\b/i.test(
      party.trim(),
    )
  );
}

/** The sentences of a reply with what follows each, so a reply put back together keeps its spacing. */
function sentencesOf(text: string): string[] {
  return text.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/g) ?? [];
}

/** An answer to the name question; without a `name` nothing could be heard. */
export interface NameAnswer {
  id: string;
  name?: string;
  /** The answer said who they are and nothing else. */
  alone?: boolean;
}

export interface AskedTracker {
  /** Counts the questions a line the receptionist said asks, for example the opening line. */
  noteSaid(text: string): void;
  /** The ids answered by the caller or by what is held about them, for the gate and the notice. */
  answered(facts: Readonly<Record<string, unknown>>): ReadonlySet<string>;
  /** The ids asked `ASK_LIMIT` times that still have no answer: they are not asked again. */
  letGo(facts: Readonly<Record<string, unknown>>): readonly string[];
  /** The ids without an answer that a reply to `party` may ask: not let go, and not held while they are asking. */
  askable(facts: Readonly<Record<string, unknown>>, party: string): readonly string[];
  /** The operator's wording of the first required question that may still be asked, if any. */
  nextRequiredQuestion(facts: Readonly<Record<string, unknown>>): string | undefined;
  /** What the notice adds about this turn: the questions let go, and whether to hold the next one. */
  turnNotice(facts: Readonly<Record<string, unknown>>, party: string): string | undefined;
  /**
   * The reply without the sentences that ask a question code holds back, then counted. `weighing`: what they
   * brought is being thought about, so they are not asked what the call is about (PANT-3537).
   */
  shape(text: string, facts: Readonly<Record<string, unknown>>, party: string, weighing?: boolean): string;
  /**
   * How `party` answered when `before`, what was said to them last, asked for their name (PANT-4142): with the name,
   * or with nothing that could be heard. Undefined when it was not asked, or was answered with something else.
   */
  nameHeard(party: string, before: string | undefined): NameAnswer | undefined;
  /** What is said to a caller whose name the model did not keep: its reply when that goes on, or thanks. */
  thankFor(answer: NameAnswer, text: string): string;
  /**
   * The questions a put-through need not wait for: the name, when it was asked for twice, no answer to it could be
   * heard, and why they are calling is known (PANT-4142). Any other answer, a refusal too, is not this.
   */
  unheard(facts: Readonly<Record<string, unknown>>): ReadonlySet<string>;
  /** `text` with something to answer at its end, when it has none: the next question, or what else they need. */
  goOn(text: string, facts: Readonly<Record<string, unknown>>, party: string): string;
  /** A line was cut off after `heard`: a question that was not heard was not asked (PANT-4144). */
  cutOff(heard: string): void;
}

/** A line that says what happens next, or lets them go. */
const NEXT_STEP =
  /\?|\b(?:let me|i(?:'ll| will|'m going to)|one (?:moment|second)|hold on|bear with|go ahead|tell me|let me know|please|putting you|connecting|i am all ears|i'm listening|good ?bye|bye|have a (?:good|great|nice|lovely)|take care|talk (?:to you )?(?:soon|later))\b/i;

const THEY_ARE_LEAVING =
  /\b(?:good ?bye|bye|(?:have|got|need) to (?:go|run)|that(?:'s| is|’s) (?:all|it|everything)|nothing else|no,? thank(?:s| you))\b/i;

/** Words of a remark about a name, or of doubt about it. */
const REMARK =
  /\b(?:names?|ha(?:ha)*|funny|fun|joke|joking|kidding|seriously|interesting|unusual|unique|creative|love (?:it|that)|nice one|good one)\b/i;

/** Whether a reply only thanks or greets them by their name, before any question. */
function greets(text: string, name: string): boolean {
  const [first = '', ...rest] = sentencesOf(text);
  return (
    /^(?:thanks|thank you|hi|hello|got it|great|nice to meet you)\b/i.test(first) &&
    first.split(/\s+/).length <= name.split(' ').length + 6 &&
    name.split(' ').some((word) => first.toLowerCase().includes(word.toLowerCase())) &&
    !REMARK.test(text) &&
    rest.every((sentence) => sentence.trim() === '' || sentence.includes('?'))
  );
}

export const REPEAT_NAME_LINE = 'Could you repeat your name?';
export const ANYTHING_ELSE_LINE = 'What else can I help you with?';

/**
 * `known` are the question ids answered by what the receptionist held about the caller when the conversation
 * started (their card); they count as answered and are never asked.
 */
export function createAskedTracker(config: ScreeningConfig, known: ReadonlySet<string> = new Set()): AskedTracker {
  const asked = new Map<string, number>();
  const answered = (facts: Readonly<Record<string, unknown>>): ReadonlySet<string> => {
    const stated = sanitiseFacts(config, facts);
    return new Set(
      config.questions.filter((q) => known.has(q.id) || (stated[q.id] ?? '').trim() !== '').map((q) => q.id),
    );
  };
  const missing = (facts: Readonly<Record<string, unknown>>) => {
    const done = answered(facts);
    return config.questions.filter((q) => !done.has(q.id));
  };
  const limits = new Map(config.questions.map((q) => [q.id, limitOf(q)]));
  /** What the last line counted, so that a line nobody heard can be taken back. */
  let lastCounted: string[] = [];
  /** Answers to the name question in which no name was heard, and whether one of them was something else. */
  let blanks = 0;
  let dodged = false;
  const nameQuestion = config.questions.find((q) => answerKind(q) === 'name');
  const purposeQuestion = config.questions.find((q) => answerKind(q) === 'purpose');
  const timesAsked = (id: string): number => asked.get(id) ?? 0;
  const count = (ids: Iterable<string>): void => {
    lastCounted = [...ids];
    for (const id of lastCounted) asked.set(id, timesAsked(id) + 1);
  };
  const letGo = (facts: Readonly<Record<string, unknown>>) =>
    missing(facts)
      .filter((q) => timesAsked(q.id) >= limitOf(q))
      .map((q) => q.id);

  /**
   * Why a question may not be asked in this reply, if it may not: it is answered by what is held about the
   * caller, it was let go, or it was asked already and the caller is still asking. A question the caller
   * answered in this conversation is none of these: asking it again (to spell a name) is left to the rules.
   */
  const holdOf = (
    id: string,
    open: ReadonlySet<string>,
    asking: boolean,
  ): 'known' | 'let_go' | 'asking' | undefined => {
    if (known.has(id)) return 'known';
    if (!open.has(id)) return undefined;
    if (timesAsked(id) >= (limits.get(id) ?? ASK_LIMIT)) return 'let_go';
    if (asking && timesAsked(id) >= 1) return 'asking';
    return undefined;
  };

  const asksName = (text: string): boolean =>
    nameQuestion !== undefined && sentencesOf(text).some((sentence) => asksFor(nameQuestion, sentence));

  return {
    nameHeard(party, before) {
      if (nameQuestion === undefined || known.has(nameQuestion.id) || before === undefined || !asksName(before)) return;
      const read = spokenName(party);
      if (read !== undefined) return { id: nameQuestion.id, ...read };
      if (!notHeard(party)) {
        dodged = true;
        return undefined;
      }
      blanks += 1;
      return { id: nameQuestion.id };
    },
    thankFor({ name, alone }, text) {
      if (name === undefined || alone !== true || greets(text, name)) return text;
      const goesOn = text.includes('?') && !asksName(text) && !REMARK.test(text);
      return goesOn ? text : `Thanks, ${name}.`;
    },
    unheard(facts) {
      const open = nameQuestion !== undefined && !answered(facts).has(nameQuestion.id);
      const reason = purposeQuestion !== undefined && answered(facts).has(purposeQuestion.id);
      return new Set(open && reason && !dodged && blanks >= ASK_LIMIT ? [nameQuestion.id] : []);
    },
    goOn(text, facts, party) {
      if (text.trim() === '' || NEXT_STEP.test(text) || THEY_ARE_LEAVING.test(party)) return text;
      const asking = isAsking(party);
      const open = missing(facts);
      const ids = new Set(open.map((q) => q.id));
      const next = open.find((q) => q.required && holdOf(q.id, ids, asking) === undefined);
      if (next !== undefined) count([next.id]);
      const again = next !== undefined && next === nameQuestion && timesAsked(next.id) > 1;
      return `${text.trim()} ${next === undefined ? ANYTHING_ELSE_LINE : again ? REPEAT_NAME_LINE : next.ask}`;
    },
    cutOff(heard) {
      const sentences = sentencesOf(heard);
      for (const id of lastCounted) {
        const question = config.questions.find((q) => q.id === id);
        if (question === undefined || sentences.some((sentence) => asksFor(question, sentence))) continue;
        asked.set(id, Math.max(0, timesAsked(id) - 1));
      }
      lastCounted = [];
    },
    noteSaid(text) {
      const ids = new Set<string>();
      for (const sentence of sentencesOf(text))
        for (const q of config.questions) if (asksFor(q, sentence)) ids.add(q.id);
      count(ids);
    },
    answered,
    letGo,
    askable(facts, party) {
      const asking = isAsking(party);
      return missing(facts)
        .filter((q) => holdOf(q.id, new Set([q.id]), asking) === undefined)
        .map((q) => q.id);
    },
    nextRequiredQuestion(facts) {
      // A required question let go means the screening cannot finish: the way on is a message, not the next question.
      const next = missing(facts).find((q) => q.required);
      return next === undefined || timesAsked(next.id) >= ASK_LIMIT ? undefined : next.ask;
    },
    turnNotice(facts, party) {
      const left = missing(facts);
      const gone = letGo(facts);
      const lines: string[] = [];
      const required = gone.filter((id) => limits.get(id) === ASK_LIMIT);
      const optional = gone.filter((id) => !required.includes(id));
      if (optional.length > 0) lines.push(`Asked already and optional, so do not ask again: ${optional.join(', ')}.`);
      if (required.length > 0) {
        lines.push(
          `Asked ${ASK_LIMIT} times without an answer, so do not ask them again: ${required.join(', ')}. Once the caller has nothing more to ask, take a message with what you know.`,
        );
      }
      const next = left.find((q) => timesAsked(q.id) < limitOf(q));
      if (next !== undefined && isAsking(party) && timesAsked(next.id) >= 1) {
        lines.push(
          `The caller is asking questions: answer them, and do not ask ${next.id} in this reply; ask it again once they have no more questions.`,
        );
      }
      return lines.length === 0 ? undefined : lines.join(' ');
    },
    shape(text, facts, party, weighing = false) {
      const open = new Set(missing(facts).map((q) => q.id));
      const asking = isAsking(party);
      const sentences = sentencesOf(text);
      const kept: string[] = [];
      const askedNow = new Set<string>();
      const holds = new Set<string>();
      for (const sentence of sentences) {
        const asks = config.questions.filter((q) => asksFor(q, sentence));
        const why = asks.map((q) => (weighing && answerKind(q) === 'purpose' ? 'known' : holdOf(q.id, open, asking)));
        if (asks.length > 0 && why.every((hold) => hold !== undefined)) {
          for (const hold of why) if (hold !== undefined) holds.add(hold);
          continue;
        }
        for (const q of asks) if (open.has(q.id)) askedNow.add(q.id);
        kept.push(sentence);
      }
      if (holds.size === 0) {
        count(askedNow);
        return text;
      }
      let out = kept.join('').trim();
      if (out === '') {
        if (holds.size === 1 && holds.has('asking')) {
          // Only the question, and no answer: that is not asking it in the same turn as an answer.
          out = text;
          for (const q of config.questions)
            if (open.has(q.id) && sentences.some((s) => asksFor(q, s))) askedNow.add(q.id);
        } else {
          // Nothing is left to say: the next question, or once one was let go the way to a message.
          const next = holds.has('let_go') ? undefined : missing(facts).find((q) => q.required);
          const ask = next !== undefined && holdOf(next.id, open, false) === undefined ? next : undefined;
          out = ask?.ask ?? PASS_ON_LINE;
          if (ask !== undefined) askedNow.add(ask.id);
        }
      }
      count(askedNow);
      return out;
    },
  };
}

/** What a card line about the caller's identity is called when it holds the answer of a question of this kind. */
const CARD_NAMES: Readonly<Partial<Record<AnswerKind, RegExp>>> = Object.freeze({
  name: /\bname\b/i,
  company: /\b(company|organi[sz]ation|business|firm|employer|works? (at|for))\b/i,
});

/** One line of the caller's card, as much of it as tells which question it answers. */
export interface KnownLine {
  kind: string;
  name: string;
  value: string;
  done?: string | undefined;
}

/**
 * The questions the caller's card already answers (PANT-3001): a name or a company, never why they call,
 * which is new each time. A question counts only when the card holds one value for it; two (two people on
 * one number) leave it to be asked.
 */
export function knownFromCard(config: ScreeningConfig, lines: readonly KnownLine[]): ReadonlySet<string> {
  const known = new Set<string>();
  for (const question of config.questions) {
    const named = CARD_NAMES[answerKind(question)];
    if (named === undefined) continue;
    const values = new Set(
      lines
        .filter((line) => line.kind === 'identity' && line.done === undefined && named.test(line.name))
        .map((line) => line.value.trim().toLowerCase())
        .filter((value) => value !== ''),
    );
    if (values.size === 1) known.add(question.id);
  }
  return known;
}
