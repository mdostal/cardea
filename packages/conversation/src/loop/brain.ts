// The thinking brain (PANT-2904, PANT-3537): one conversation, a quick front and a deep thinker behind it.
// The front model answers every turn at its normal speed. The deep model never speaks to the other party:
// it works in the background on jobs (`jobs.ts`), and what it brings back goes into a later front turn as
// data, for the front to say in its own words. Two ways a job starts: the front hands over a question it
// cannot answer well in time, or code sees something worth preparing for (an offer, a hard question,
// something from memory or knowledge) and starts on notes without being asked.
// The rules in this file hold in code, outside both models (D38):
// - a front turn never waits for the brain: a job starts after the reply left;
// - the brain is called as the front is: tool-free, under the same `TrustedRules`, with only what the
//   front saw on the turn that asked (its memory and context parts, the history) plus what the
//   application's `context` hook gives, which is what this receptionist may read (D10, D58);
// - what the brain says is model output over the other party's words: it reaches the front model only
//   as `origin: "brain"` parts, never as a rule or a notice, and the caller hears it only through a
//   front reply, which passes the guard, the limits and the monitor like any other;
// - every job has a deadline, every conversation a number of jobs and a budget of the brain's own, and a
//   job that is late or fails changes nothing the caller already heard. The brain can never end a call;
// - questions are answered in the order they were asked: only the oldest open one is ever offered;
// - prepared notes belong to a subject. When it turns out to be another one they leave the front's context
//   at once and stay in the record as set aside.
// The front's notices are the engine's own words and name thoughts by id only; a question or an answer
// is never put in a notice.
import { type HistoryMessage, type LlmAdapter, LlmError, type LlmRequest, type LlmResponse } from '../llm.js';
import { brainPart } from '../parts.js';
import type { TrustedRules } from '../rules.js';
import type { ContentPart, Turn } from '../turn.js';
import { THOUGHT_CAPS, type ThoughtDecision } from './actions.js';
import {
  answerRunner,
  gaveReply,
  type JobInput,
  type JobKind,
  type JobRunner,
  prepareRunner,
  worthPreparing,
} from './jobs.js';
import { costUnits } from './limit-counter.js';
import { systemNotice } from './model-input.js';
import type { Clock } from './types.js';

/** The brain's numbers when the configuration does not set them. */
export const BRAIN_DEFAULTS = Object.freeze({
  /** How long one thought may take, from the turn that asked for it, in milliseconds. */
  timeoutMs: 20_000,
  /** Output tokens of one brain call. */
  maxOutputTokens: 600,
  /** Thoughts one conversation may start. */
  maxThoughts: 4,
  /** Thoughts open at once; past it the front is told it cannot start another. */
  maxOpen: 3,
  /** Front turns a ready thought is offered on before it is given up and left for the operator. */
  offerTurns: 2,
  /** Front turns that ask about one matter before the considered reply is due. */
  questionTurns: 3,
  /** Times one conversation may work on its prepared notes. */
  maxPrepares: 8,
  /** The brain's own budget in cost units (input plus four times output); it never ends the call. */
  maxCostUnits: 200_000,
});

/** The most details the other party may add to one thought while it is open; each starts the brain again. */
export const THOUGHT_DETAILS_MAX = 4;

/**
 * One thought as the application sees it. `question` (the front model's words over the other party's)
 * and `answer` (the brain's) are untrusted text: data for the operator, never instructions.
 */
export interface ThoughtRecord {
  readonly id: string;
  /** `answer`: a question the front handed over. `prepare`: notes for the talk, started by code. */
  readonly kind: JobKind;
  /** The company or subject the notes are for, when the front named one. Untrusted. */
  readonly subject?: string;
  readonly question: string;
  readonly status: 'thinking' | 'answered' | 'failed';
  /** Set when answered: whether the brain found the answer. */
  readonly found?: boolean;
  readonly answer?: string;
  /** Where the answer came from: the first line of each source used, attached by code. */
  readonly sources?: readonly string[];
  /** Set when failed: the deadline passed, or the brain model failed. */
  readonly failure?: 'timeout' | 'model';
  /**
   * How the thought left the backlog: brought in by the front, made moot, never brought in, or set aside
   * because it was prepared for another company or subject.
   */
  readonly closed?: 'told' | 'dropped' | 'given_up' | 'set_aside';
  /** Details the other party added while it was open. */
  readonly details: number;
  readonly askedAtMs: number;
  readonly answeredAtMs?: number;
}

/** A change to one thought, for the event stream. It holds the record; the record's text is untrusted. */
export interface ThoughtEvent {
  type: 'asked' | 'added' | 'answered' | 'failed' | 'told' | 'dropped' | 'given_up' | 'set_aside';
  thought: ThoughtRecord;
  /** For `answered` and `failed`: milliseconds from the ask, on the conversation's clock. */
  ms?: number;
}

/** The brain of a conversation: a second model, its budget, and the application's hooks. */
export interface BrainConfig {
  llm: LlmAdapter;
  /** Per thought, from the turn that asked; `BRAIN_DEFAULTS.timeoutMs` when absent. */
  timeoutMs?: number;
  maxOutputTokens?: number;
  maxThoughts?: number;
  maxOpen?: number;
  /** Prepares notes without being asked, when code sees something worth preparing for (PANT-3537). Off unless set. */
  prepare?: boolean;
  maxPrepares?: number;
  /** The brain's own budget, in cost units. Reaching it stops the brain, never the call. */
  maxCostUnits?: number;
  /** How much the brain may think; as little as the model can when absent. */
  thinking?: LlmRequest<unknown>['thinking'];
  /**
   * More for one job to read: this contact's memory and what this receptionist may know, asked with the
   * question once per brain call. Only text parts of origin `memory` are taken, up to `BRAIN_CONTEXT_MAX_CHARS`; any other part
   * is dropped. It must hand out only what this receptionist may read (D58). A hook that fails adds nothing.
   */
  context?: (question: string, turn: Turn) => Promise<readonly ContentPart[]>;
  /** Told of every change to a thought. A hook that throws changes nothing. */
  onThought?: (event: ThoughtEvent) => void;
}

/** True when the operator should hear of this thought: it was not made moot, and the caller did not get its answer. */
export function isFollowUp(thought: ThoughtRecord): boolean {
  if (thought.kind === 'prepare') return false; // Notes for the talk, not a question somebody asked.
  if (thought.closed === 'dropped') return false;
  return thought.closed !== 'told' || thought.status !== 'answered' || thought.found !== true;
}

/** Always, while a thought may be started. */
export const THINK_NOTICE =
  'You can think in the background. When a question needs your notes or careful thought and you cannot answer it well right now, put it in thought.ask as a short question, say a short holding line in your own words (vary it, and promise nothing), and keep screening, for example "Let me check my notes. While I look, what is the project about?" If another question comes up, say you will answer in order. Before wrapping up with a question pending, say you will need to get back to them on it without promising an outcome.';

/** When no thought may be started. */
export const NO_THINK_NOTICE =
  'You cannot start another thought now. If something needs more time, say you will get back to them on it.';

/** While a thought is open. */
export const OPEN_NOTICE =
  'Your open thoughts are in the thought parts. Do not answer one yourself before it is ready. When the other party adds a detail that bears on one, list its id in thought.add; when they make one moot (they answer it themselves or drop the subject for good), list its id in thought.drop.';

/** The oldest open thought is ready. */
export const readyNotice = (id: string): string =>
  `Thought ${id} is ready. Bring it in now, in your own words, for example "I was thinking about what you asked...", and list ${id} in thought.told. If they asked something new since, answer in order: this thought first, then say you will come to the new question.`;

/** The oldest open thought could not be finished. */
export const failedNotice = (id: string): string =>
  `Thought ${id} could not be finished. Tell them you will get back to them on it, and list ${id} in thought.told.`;

/** How the front picks its move, with a brain that prepares (PANT-3537). */
export const MOVES_NOTICE =
  'You are the voice of a conversation with somebody thinking behind you. In thought.move pick one move for this turn. answer: whenever you can answer from what you have; small talk, who you are, simple facts and anything urgent are always answered at once. hold: only for something that deserves real thought, such as an offer or a hard question: say in your own words that you want to understand it first, then ask one thing that helps you judge it, about their point and not about them. The first time, ask whether a few questions are all right. park: when they raise something else that cannot be answered now, say you will come back to it, put it in thought.ask, and go on with what helps. return: bring back what was parked or prepared, by yourself, without being asked. Never hold or park twice running, never use the same holding line twice, and ask one question at a time. Every reply is at most three short sentences. Take in what they just said before you go on. Do not finish while something is open, while they are still answering, or before you know how to reach them, unless they are leaving or will not say. When you finish, say what happens next.';

/** The turn that brought something worth thinking about. */
export const OPENING_NOTICE =
  'They just brought something that deserves real thought, and somebody is thinking about it for you now. An offer, a share or a price they name for you is never answered from your knowledge: pick hold. If it is a question and your knowledge answers it fully, answer it and ask one question that helps you understand their case. If it is urgent, show that you see the hurry and ask only how to reach them and what somebody needs to know to help; do not quote terms, prices or waiting times at them. Otherwise pick hold: with real interest, and in your own words, say you would like to understand it a little before saying anything about it, and ask whether a few questions are all right. Do not say what you cannot do or agree to, do not say it is settled by others, do not judge it, and do not ask how to reach them yet.';

/** While notes are being prepared and none are ready. */
export const PREPARING_NOTICE =
  'Somebody is thinking about what they said and will have notes for you in a moment. Do not judge an offer yet and do not say it will only be passed on: show interest and ask one useful question about it. Answer anything simple right away.';

/** Notes are there, and more should be asked before the reply is given. */
export const notesNotice = (id: string): string =>
  `Notes ${id} are ready for you. Take in what they just said, then ask the first question of the notes that was not asked or answered yet, in your own words and one at a time. When there is one thing you do not know, say so in a few words and still ask it. Ask how to reach them only after the questions of the notes. Skip it when they asked something simple, are in a hurry or are leaving. Never read the notes out or mention them.`;

/** Notes are there and it is time to give the reply. */
export const replyNotice = (id: string): string =>
  `Notes ${id} hold a considered reply and enough is known. Come back to it now by yourself (thought.move return). First the view, in your own words and naming their point: one thing from the notes that speaks for it and one that gives pause. That view is what they are waiting for: never leave it out, and never say only that it is passed on or that you cannot agree. Then, in a few words and once, that somebody here decides. List ${id} in thought.told. Ask how to reach them only if you do not know yet. What you already told them stands: never say now that you do not have it. Agree to nothing. Three short sentences, under sixty words.`;

/** The reply of the notes was given. */
export const GIVEN_NOTICE =
  'You gave your considered reply. Do not repeat it. Answer what they say to it, make sure you know how to reach them, say what happens next, and finish when they are done.';

/** The notes were for another company or subject. */
export const SET_ASIDE_NOTICE =
  'You had prepared for something else, and those notes are gone. Say so honestly in a few words, for example that you had prepared for something else, and ask about what it is really about. Use nothing you said or thought about the earlier one.';

/** The front wants to close with work open: it is asked again once with this. */
export const NOT_YET_NOTICE =
  'You were about to finish, but not everything is settled: a question is still open, or your considered reply was not given. Do not finish now: set action to null, and do not say goodbye or that you will pass it on. First take in what they just said in a few words. Then, when the thought parts hold a considered reply that is ready, give it now; otherwise ask the next question of your notes, or one useful question about their point.';

/** What one front turn gets from the brain: parts for its context, and the thought it is offered. */
export interface BrainTurn {
  parts: readonly ContentPart[];
  /** The id offered as ready (or failed) this turn, which `told` may name. */
  offered?: string;
}

/** What the engine hands the brain after a reply of the front model's own words left. */
export interface BrainApply {
  turn: Turn;
  /** What the other party said this turn, as the history keeps it. */
  party: string;
  /** What the front saw from memory and the context hooks on this turn. */
  seen: readonly ContentPart[];
  history: readonly HistoryMessage[];
  /** What was said to them this turn. */
  reply: string;
  offered: string | undefined;
}

/** A turn as the notes need it. */
export type BrainTurnContext = Omit<BrainApply, 'offered' | 'reply'>;

/** The engine's side of the brain. */
export interface ThoughtDesk {
  forTurn(): BrainTurn;
  apply(thought: ThoughtDecision | null | undefined, ctx: BrainApply): void;
  /** Starts on notes as a turn comes in, beside the front's own call, when there are none and code sees a reason. */
  begin(ctx: BrainTurnContext): void;
  /** Starts or renews the notes after a reply left, whoever wrote it. Does nothing unless `prepare` is set. */
  prepare(ctx: BrainTurnContext): void;
  /**
   * Whether closing now would leave something unsaid that is ready or on its way: the front is then asked
   * again. `told` names what the closing reply brings in.
   */
  unfinished(thought: ThoughtDecision | null | undefined): boolean;
  /** Whether a question the other party asked is open and this reply does not bring it in. */
  owes(thought: ThoughtDecision | null | undefined): boolean;
  /** The conversation is over: notes nobody will use are not worked on. Questions run on, for the operator. */
  over(): void;
  list(): readonly ThoughtRecord[];
  settled(): Promise<readonly ThoughtRecord[]>;
}

interface Thought {
  id: string;
  kind: JobKind;
  subject?: string;
  question: string;
  status: ThoughtRecord['status'];
  found?: boolean;
  answer?: string;
  sources?: readonly string[];
  /** Notes only: the considered reply. */
  reply?: string;
  failure?: ThoughtRecord['failure'];
  closed?: ThoughtRecord['closed'];
  details: string[];
  askedAtMs: number;
  answeredAtMs?: number;
  offered: number;
  turn: Turn;
  seen: readonly ContentPart[];
  history: readonly HistoryMessage[];
  /** Notes on the same words: until they are given, set aside or failed, the front is not offered this one beside them. */
  waitsFor?: Thought;
  /** The running call, aborted when a newer one replaces it or the thought closes. */
  call?: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  deadlineAt: number;
  /** Notes only: something was said since the running call started, so it runs again when it lands. */
  behind?: boolean;
}

function count(value: number | undefined, fallback: number, what: string): number {
  const n = value ?? fallback;
  if (!Number.isFinite(n) || n < 0) throw new RangeError(`brain ${what} must be a finite, non-negative number`);
  return n;
}

const record = (thought: Thought): ThoughtRecord =>
  Object.freeze({
    id: thought.id,
    kind: thought.kind,
    ...(thought.subject === undefined ? {} : { subject: thought.subject }),
    question: thought.question,
    status: thought.status,
    ...(thought.found === undefined ? {} : { found: thought.found }),
    ...(thought.answer === undefined ? {} : { answer: thought.answer }),
    ...(thought.sources === undefined || thought.sources.length === 0 ? {} : { sources: thought.sources }),
    ...(thought.failure === undefined ? {} : { failure: thought.failure }),
    ...(thought.closed === undefined ? {} : { closed: thought.closed }),
    details: thought.details.length,
    askedAtMs: thought.askedAtMs,
    ...(thought.answeredAtMs === undefined ? {} : { answeredAtMs: thought.answeredAtMs }),
  });

/**
 * Builds the brain of one conversation. `charge` is told a brain call's usage, for the counters; the
 * brain's budget is its own, and past it the brain starts nothing more.
 */
export function createThoughtDesk(
  cfg: BrainConfig,
  deps: { rules: () => TrustedRules; clock: Clock; charge: (usage: LlmResponse<unknown>['usage']) => void },
): ThoughtDesk {
  const timeoutMs = count(cfg.timeoutMs, BRAIN_DEFAULTS.timeoutMs, 'timeoutMs');
  const maxOutputTokens = count(cfg.maxOutputTokens, BRAIN_DEFAULTS.maxOutputTokens, 'maxOutputTokens');
  const maxThoughts = count(cfg.maxThoughts, BRAIN_DEFAULTS.maxThoughts, 'maxThoughts');
  const maxOpen = count(cfg.maxOpen, BRAIN_DEFAULTS.maxOpen, 'maxOpen');
  const maxPrepares = count(cfg.maxPrepares, BRAIN_DEFAULTS.maxPrepares, 'maxPrepares');
  const maxCostUnits = count(cfg.maxCostUnits, BRAIN_DEFAULTS.maxCostUnits, 'maxCostUnits');
  const thoughts: Thought[] = [];
  let units = 0;
  let prepares = 0;
  /** The notes the front works with now; the last one that was not set aside. */
  let notes: Thought | undefined;
  /** The front is told once that what it had was for something else. */
  let setAside = false;
  let waiters: (() => void)[] = [];

  const model = {
    llm: cfg.llm,
    rules: deps.rules,
    maxOutputTokens,
    ...(cfg.thinking === undefined ? {} : { thinking: cfg.thinking }),
    ...(cfg.context === undefined ? {} : { context: cfg.context }),
    charge: (usage: LlmResponse<unknown>['usage']): void => {
      units += costUnits(usage);
      deps.charge(usage);
    },
  };
  // One runner per kind of work; another kind is another entry here.
  const runners: Readonly<Record<JobKind, JobRunner>> = { answer: answerRunner(model), prepare: prepareRunner(model) };

  const spent = (): boolean => units >= maxCostUnits;

  const emit = (type: ThoughtEvent['type'], thought: Thought, ms?: number): void => {
    try {
      cfg.onThought?.({ type, thought: record(thought), ...(ms === undefined ? {} : { ms }) });
    } catch {
      // The event stream is the application's; a hook that throws changes nothing here.
    }
  };

  const wake = (): void => {
    if (thoughts.some((thought) => thought.status === 'thinking')) return;
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  };

  const questions = (): Thought[] => thoughts.filter((thought) => thought.kind === 'answer');
  const open = (): Thought[] => questions().filter((thought) => thought.closed === undefined);
  const waits = ({ waitsFor }: Thought): boolean =>
    waitsFor !== undefined && waitsFor.closed === undefined && waitsFor.status !== 'failed';
  const canAsk = (): boolean => !spent() && questions().length < maxThoughts && open().length < maxOpen;

  const stop = (thought: Thought): void => {
    thought.call?.abort();
    thought.call = undefined;
    if (thought.deadline !== undefined) clearTimeout(thought.deadline);
    thought.deadline = undefined;
  };

  const fail = (thought: Thought, failure: NonNullable<ThoughtRecord['failure']>): void => {
    stop(thought);
    // Notes that were there stay: a late second look takes nothing away.
    if (thought.kind === 'prepare' && thought.answer !== undefined) {
      thought.status = 'answered';
      wake();
      return;
    }
    thought.status = 'failed';
    thought.failure = failure;
    thought.answeredAtMs = deps.clock.now();
    emit('failed', thought, thought.answeredAtMs - thought.askedAtMs);
    wake();
  };

  /** Starts (or starts again, with what was added so far) the work of one thought. */
  const run = (thought: Thought): void => {
    thought.call?.abort();
    const call = new AbortController();
    thought.call = call;
    thought.status = 'thinking';
    thought.failure = undefined;
    if (thought.kind === 'answer') {
      // An answer is stale once a detail was added; notes are used until better ones are there.
      thought.found = undefined;
      thought.answer = undefined;
      thought.sources = undefined;
      thought.answeredAtMs = undefined;
    }
    if (thought.details.length) emit('added', thought);
    if (thought.deadline === undefined) {
      const remaining = thought.deadlineAt - deps.clock.now();
      if (remaining <= 0) {
        fail(thought, 'timeout');
        return;
      }
      thought.deadline = setTimeout(() => {
        thought.deadline = undefined;
        if (thought.status === 'thinking') fail(thought, 'timeout');
      }, remaining);
    }
    const live = (): boolean => thought.call === call && !call.signal.aborted;
    const input: JobInput = {
      question: thought.question,
      ...(thought.subject === undefined ? {} : { subject: thought.subject }),
      details: [...thought.details],
      turn: thought.turn,
      seen: thought.seen,
      history: thought.history,
    };
    const askedAt = thought.kind === 'prepare' ? deps.clock.now() : thought.askedAtMs;
    void (async () => {
      const timeLeft = (): number => thought.deadlineAt - deps.clock.now();
      let result: Awaited<ReturnType<JobRunner['run']>>;
      try {
        result = await runners[thought.kind].run(input, { signal: call.signal, timeLeft });
      } catch (error) {
        if (!live()) return;
        fail(thought, error instanceof LlmError && error.kind === 'timeout' ? 'timeout' : 'model');
        return;
      }
      if (!live()) return;
      if (result === undefined) return fail(thought, 'model');
      stop(thought);
      thought.status = 'answered';
      thought.found = result.found;
      thought.answer = result.text;
      thought.sources = result.sources;
      thought.reply = result.reply;
      thought.answeredAtMs = deps.clock.now();
      emit('answered', thought, thought.answeredAtMs - askedAt);
      if (thought.behind) renew(thought);
      wake();
    })();
  };

  /** Works on the notes again, with the conversation as it now stands. */
  const renew = (thought: Thought): void => {
    thought.behind = false;
    if (spent() || prepares >= maxPrepares || thought.closed !== undefined) return;
    prepares += 1;
    thought.deadlineAt = deps.clock.now() + timeoutMs;
    run(thought);
  };

  const close = (thought: Thought, closed: NonNullable<ThoughtRecord['closed']>): void => {
    if (thought.closed !== undefined) return;
    const thinking = thought.status === 'thinking';
    const moot = closed === 'dropped' || closed === 'set_aside';
    // A thought let go while it still runs runs on, so the operator gets its answer; a moot one stops.
    if (moot || thought.kind === 'prepare') stop(thought);
    thought.closed = closed;
    if (thinking && (moot || thought.kind === 'prepare')) {
      thought.status = thought.answer === undefined ? 'failed' : 'answered';
      emit(closed, thought);
      wake();
      return;
    }
    emit(closed, thought);
  };

  /**
   * The considered reply may be given: the deep model says enough is known, or the front asked its share of
   * questions. Without the second a careful model would have the caller questioned for ever.
   */
  const ready = (thought: Thought): boolean =>
    thought.answer !== undefined && (thought.found === true || thought.offered >= BRAIN_DEFAULTS.questionTurns);

  /** The notes as the front may see them: only the ones for the present subject, never what was set aside. */
  const notesParts = (): ContentPart[] => {
    if (cfg.prepare !== true) return [];
    const parts: ContentPart[] = [systemNotice(MOVES_NOTICE)];
    if (setAside) parts.push(systemNotice(SET_ASIDE_NOTICE));
    if (notes === undefined) return parts;
    if (notes.closed === 'told') parts.push(systemNotice(GIVEN_NOTICE));
    else if (notes.answer !== undefined) {
      const about = notes.subject === undefined ? '' : ` about ${notes.subject}`;
      parts.push(brainPart(`Notes ${notes.id}${about}\n${notes.answer}`));
      parts.push(systemNotice(ready(notes) ? replyNotice(notes.id) : notesNotice(notes.id)));
    } else if (notes.status === 'thinking') {
      parts.push(systemNotice(notes.offered === 0 ? OPENING_NOTICE : PREPARING_NOTICE));
    }
    return parts;
  };

  const forTurn = (): BrainTurn => {
    const pending = open().filter((thought) => !waits(thought));
    const parts: ContentPart[] = [];
    const head = pending[0];
    let offered: string | undefined;
    for (const thought of pending) {
      if (thought === head && thought.status === 'answered') {
        offered = thought.id;
        parts.push(
          brainPart(
            thought.found
              ? `Thought ${thought.id}, ready. Question: ${thought.question} What you found: ${thought.answer}`
              : `Thought ${thought.id}, ready. Question: ${thought.question} Your notes do not answer it: ${thought.answer}`,
          ),
        );
      } else if (thought === head && thought.status === 'failed') {
        offered = thought.id;
        parts.push(brainPart(`Thought ${thought.id}, could not be finished. Question: ${thought.question}`));
      } else {
        const where = thought.status === 'thinking' ? 'still thinking' : `waiting for ${head?.id ?? ''}`;
        parts.push(brainPart(`Thought ${thought.id}, ${where}. Question: ${thought.question}`));
      }
    }
    parts.push(...notesParts());
    if (pending.length > 0) parts.push(systemNotice(OPEN_NOTICE));
    if (offered !== undefined) {
      parts.push(systemNotice(head?.status === 'failed' ? failedNotice(offered) : readyNotice(offered)));
    }
    parts.push(systemNotice(canAsk() ? THINK_NOTICE : NO_THINK_NOTICE));
    return Object.freeze({ parts: Object.freeze(parts), ...(offered === undefined ? {} : { offered }) });
  };

  const ids = (list: readonly string[] | undefined): Set<string> => new Set((list ?? []).slice(0, THOUGHT_CAPS.ids));

  const newThought = (kind: JobKind, question: string, ctx: BrainTurnContext): Thought => {
    const now = deps.clock.now();
    const thought: Thought = {
      id: `t${thoughts.length + 1}`,
      kind,
      question,
      status: 'thinking',
      details: [],
      askedAtMs: now,
      offered: 0,
      turn: ctx.turn,
      seen: Object.freeze([...ctx.seen]),
      history: ctx.history,
      deadlineAt: now + timeoutMs,
    };
    thoughts.push(thought);
    return thought;
  };

  const startNotes = (ctx: BrainTurnContext, subject?: string): void => {
    if (spent() || prepares >= maxPrepares) return;
    prepares += 1;
    notes = newThought('prepare', ctx.party.trim().slice(0, THOUGHT_CAPS.question), ctx);
    if (subject !== undefined) notes.subject = subject;
    emit('asked', notes);
    run(notes);
  };

  const apply = (decision: ThoughtDecision | null | undefined, ctx: BrainApply): void => {
    const byId = (id: string): Thought | undefined =>
      thoughts.find((thought) => thought.id === id && thought.closed === undefined);
    if (notes !== undefined) notes.offered += 1;
    // The front was told on this turn, and its own words left: it does not need to hear it again.
    setAside = false;
    if (cfg.prepare === true) {
      const subject = decision?.about?.trim().slice(0, THOUGHT_CAPS.about);
      if (subject && notes?.turn === ctx.turn && notes.closed === undefined && notes.answer === undefined) {
        // The front only named what this very turn started the notes for: nothing old to set aside.
        notes.subject = subject;
      } else if (subject && notes !== undefined && subject.toLowerCase() !== notes.subject?.toLowerCase()) {
        if (notes.closed === undefined) {
          setAside = notes.answer !== undefined;
          close(notes, 'set_aside');
        }
        notes = undefined;
        startNotes(ctx, subject);
      } else if (
        notes !== undefined &&
        notes.closed === undefined &&
        notes.reply !== undefined &&
        ((ready(notes) && (ids(decision?.told).has(notes.id) || decision?.move === 'return')) ||
          gaveReply(ctx.reply, notes.reply))
      ) {
        const given = notes;
        close(given, 'told');
        for (const thought of open()) if (thought.waitsFor === given) close(thought, 'told');
      }
    }
    // Moot first, then new details: a thought the other party changed is never told or given up as it was.
    for (const id of ids(decision?.drop)) {
      const thought = byId(id);
      if (thought?.kind === 'answer') close(thought, 'dropped');
    }
    const said = ctx.party.trim();
    for (const id of ids(decision?.add)) {
      const thought = byId(id);
      if (thought?.kind !== 'answer' || said === '') continue;
      if (thought.details.length >= THOUGHT_DETAILS_MAX || spent()) {
        // A superseded answer must never be offered even when another call is out of budget.
        thought.answer = undefined;
        thought.found = undefined;
        fail(thought, 'model');
        continue;
      }
      // The thought gets the new detail and the conversation as it now stands; an answer it had is stale.
      thought.details.push(said);
      thought.history = ctx.history;
      thought.offered = 0;

      run(thought);
    }
    const offered = ctx.offered === undefined ? undefined : byId(ctx.offered);
    if (offered && offered.status !== 'thinking') {
      if (ids(decision?.told).has(offered.id)) close(offered, 'told');
      else {
        offered.offered += 1;
        if (offered.offered >= BRAIN_DEFAULTS.offerTurns) close(offered, 'given_up');
      }
    }
    const question = decision?.ask?.trim().slice(0, THOUGHT_CAPS.question);
    if (question && canAsk()) {
      const thought = newThought('answer', question, ctx);
      // The notes started on this very turn work on the same words and give the fuller reply: it waits for them.
      if (notes?.turn === ctx.turn && notes.closed === undefined && notes.answer === undefined)
        thought.waitsFor = notes;
      emit('asked', thought);
      run(thought);
    }
  };

  const begin = (ctx: BrainTurnContext): void => {
    if (cfg.prepare !== true || (notes !== undefined && notes.closed === undefined)) return;
    // What memory holds is no reason by itself here: nothing was looked up for this turn yet.
    if (worthPreparing(ctx.party.trim(), [])) startNotes(ctx, notes?.subject);
  };

  const prepare = (ctx: BrainTurnContext): void => {
    if (cfg.prepare !== true) return;
    const said = ctx.party.trim();
    if (notes === undefined || notes.closed !== undefined) {
      // Notes given on this very turn are not made again for the same words.
      if (notes?.turn !== ctx.turn && worthPreparing(said, ctx.seen)) startNotes(ctx, notes?.subject);
      return;
    }
    if (notes.closed !== undefined || notes.turn === ctx.turn || said === '') return;
    // What they added goes into the notes; a call that runs is let finish, so there are notes to use.
    notes.turn = ctx.turn;
    notes.history = ctx.history;
    notes.seen = Object.freeze([...ctx.seen]);
    if (notes.status === 'thinking') notes.behind = true;
    else renew(notes);
  };

  const mentions = (thought: ThoughtDecision | null | undefined, id: string): boolean =>
    ids(thought?.told).has(id) || ids(thought?.drop).has(id);

  /** The front gives the considered reply on this turn. */
  const gives = (thought: ThoughtDecision | null | undefined): boolean =>
    notes !== undefined && ready(notes) && (mentions(thought, notes.id) || thought?.move === 'return');

  const unfinished = (thought: ThoughtDecision | null | undefined): boolean => {
    if (open().some((item) => item.status !== 'failed' && !waits(item) && !mentions(thought, item.id))) return true;
    if (notes === undefined || notes.closed !== undefined || notes.status === 'failed') return false;
    return !gives(thought);
  };

  return Object.freeze({
    forTurn,
    apply,
    begin,
    prepare,
    unfinished,
    owes: (thought: ThoughtDecision | null | undefined) =>
      questions().some(
        (item) =>
          (item.closed === undefined || item.closed === 'given_up') &&
          !mentions(thought, item.id) &&
          !(waits(item) && gives(thought)),
      ),
    over: () => {
      if (notes !== undefined) close(notes, 'given_up');
    },
    list: () => Object.freeze(thoughts.map(record)),
    settled: () =>
      new Promise<readonly ThoughtRecord[]>((resolve) => {
        waiters.push(() => resolve(Object.freeze(thoughts.map(record))));
        wake();
      }),
  });
}
