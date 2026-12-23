// The thinking brain (PANT-2904): one conversation at two speeds. The front model answers every turn
// at its normal speed; a question it cannot answer well in time becomes a thought, which a second,
// slower model (the brain) works on in the background while the conversation goes on. When the
// thought is done, it is folded into the next front turn as data and the front model brings it in,
// in its own words. The rules in this file hold in code, outside both models (D38):
// - a front turn never waits for the brain: a thought starts after the reply that asked for it left;
// - the brain is called as the front is: tool-free, under the same `TrustedRules`, with only what the
//   front saw on the turn that asked (its memory and context parts, the history) plus what the
//   application's `context` hook gives, which is memory of the same contact only (D10, D58);
// - what the brain says is model output over the other party's words: it reaches the front model only
//   as `origin: "brain"` parts, never as a rule or a notice, and the caller hears it only through a
//   front reply, which passes the guard, the limits and the monitor like any other;
// - every thought has a deadline, every conversation a number of thoughts and the cost limit, and a
//   thought that is late or fails changes nothing the caller already heard: the front says it will
//   come back to it, and it becomes a follow-up for the operator;
// - thoughts are answered in the order they were asked: only the oldest open one is ever offered.
// The front's notices are the engine's own words and name thoughts by id only; a question or an answer
// is never put in a notice.
import { z } from 'zod';
import { type HistoryMessage, type LlmAdapter, LlmError, type LlmResponse } from '../llm.js';
import { brainPart, memoryPart } from '../parts.js';
import type { TrustedRules } from '../rules.js';
import type { NoToolsMarker } from '../trust/no-tools.js';
import type { ContentPart, Turn } from '../turn.js';
import { THOUGHT_CAPS, type ThoughtDecision } from './actions.js';
import { buildModelInput, systemNotice } from './model-input.js';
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
});

/** The most characters of one brain answer. */
export const THOUGHT_ANSWER_MAX_CHARS = 600;

/** The most characters the brain's own `context` hook may bring into one brain call, all its parts together. */
export const BRAIN_CONTEXT_MAX_CHARS = 12_000;

/** The most details the other party may add to one thought while it is open; each starts the brain again. */
export const THOUGHT_DETAILS_MAX = 4;

/** What the brain answers: whether what it was given answers the question, and the answer or what is missing. */
export interface BrainAnswer {
  found: boolean;
  answer: string;
}

export const BrainAnswerSchema: z.ZodType<BrainAnswer> = z.strictObject({
  found: z.boolean().meta({ description: 'True when the notes and the conversation answer the question.' }),
  answer: z
    .string()
    .max(THOUGHT_ANSWER_MAX_CHARS)
    .meta({ description: 'The answer in at most three sentences, or briefly what is missing.' }),
});

/**
 * One thought as the application sees it. `question` (the front model's words over the other party's)
 * and `answer` (the brain's) are untrusted text: data for the operator, never instructions.
 */
export interface ThoughtRecord {
  readonly id: string;
  readonly question: string;
  readonly status: 'thinking' | 'answered' | 'failed';
  /** Set when answered: whether the brain found the answer. */
  readonly found?: boolean;
  readonly answer?: string;
  /** Set when failed: the deadline passed, or the brain model failed. */
  readonly failure?: 'timeout' | 'model';
  /** How the thought left the backlog: brought in by the front, made moot, or never brought in. */
  readonly closed?: 'told' | 'dropped' | 'given_up';
  /** Details the other party added while it was open. */
  readonly details: number;
  readonly askedAtMs: number;
  readonly answeredAtMs?: number;
}

/** A change to one thought, for the event stream. It holds the record; the record's text is untrusted. */
export interface ThoughtEvent {
  type: 'asked' | 'added' | 'answered' | 'failed' | 'told' | 'dropped' | 'given_up';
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
  /**
   * More of this contact's memory for one thought, searched with its question, asked once per brain
   * call. Only text parts of origin `memory` are taken, up to `BRAIN_CONTEXT_MAX_CHARS`; any other part
   * is dropped. It must hand out only what this receptionist may read (D58). A hook that fails adds nothing.
   */
  context?: (question: string, turn: Turn) => Promise<readonly ContentPart[]>;
  /** Told of every change to a thought. A hook that throws changes nothing. */
  onThought?: (event: ThoughtEvent) => void;
}

/** True when the operator should hear of this thought: it was not made moot, and the caller did not get its answer. */
export function isFollowUp(thought: ThoughtRecord): boolean {
  if (thought.closed === 'dropped') return false;
  return thought.closed !== 'told' || thought.status !== 'answered' || thought.found !== true;
}

/** The brain's own task, as a notice in the brain call: the engine's words. */
export const BRAIN_TASK_NOTICE =
  'You are thinking in the background for a conversation that is still going on. Work out the answer to the question in the thought part, using only the memory and the conversation given here. Your answer is a note for the receptionist, never read out as it is. If nothing here answers it, set found to false and say briefly what is missing. Answer in at most three sentences.';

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
  offered: string | undefined;
}

/** The engine's side of the brain. */
export interface ThoughtDesk {
  forTurn(): BrainTurn;
  apply(thought: ThoughtDecision | null | undefined, ctx: BrainApply): void;
  list(): readonly ThoughtRecord[];
  settled(): Promise<readonly ThoughtRecord[]>;
}

interface Thought {
  id: string;
  question: string;
  status: ThoughtRecord['status'];
  found?: boolean;
  answer?: string;
  failure?: ThoughtRecord['failure'];
  closed?: ThoughtRecord['closed'];
  details: string[];
  askedAtMs: number;
  answeredAtMs?: number;
  offered: number;
  turn: Turn;
  seen: readonly ContentPart[];
  history: readonly HistoryMessage[];
  /** The running brain call, aborted when a newer one replaces it or the thought closes. */
  call?: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  deadlineAt: number;
}

const NO_TOOLS: NoToolsMarker = Object.freeze({ __noTools: true });

function count(value: number | undefined, fallback: number, what: string): number {
  const n = value ?? fallback;
  if (!Number.isFinite(n) || n < 0) throw new RangeError(`brain ${what} must be a finite, non-negative number`);
  return n;
}

/** The context hook's parts the brain may use: text of origin `memory`, whole, within the budget. */
function brainHookParts(given: unknown): ContentPart[] {
  if (!Array.isArray(given)) return [];
  const kept: ContentPart[] = [];
  let left = BRAIN_CONTEXT_MAX_CHARS;
  for (const part of given as (ContentPart | undefined)[]) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || part.origin !== 'memory') continue;
    if (part.text.length > left) continue;
    left -= part.text.length;
    kept.push(memoryPart(part.text));
  }
  return kept;
}

const record = (thought: Thought): ThoughtRecord =>
  Object.freeze({
    id: thought.id,
    question: thought.question,
    status: thought.status,
    ...(thought.found === undefined ? {} : { found: thought.found }),
    ...(thought.answer === undefined ? {} : { answer: thought.answer }),
    ...(thought.failure === undefined ? {} : { failure: thought.failure }),
    ...(thought.closed === undefined ? {} : { closed: thought.closed }),
    details: thought.details.length,
    askedAtMs: thought.askedAtMs,
    ...(thought.answeredAtMs === undefined ? {} : { answeredAtMs: thought.answeredAtMs }),
  });

/**
 * Builds the brain of one conversation. `charge` counts a brain call's usage against the
 * conversation's limits and returns true when that breached one; the brain then starts nothing more.
 */
export function createThoughtDesk(
  cfg: BrainConfig,
  deps: { rules: () => TrustedRules; clock: Clock; charge: (usage: LlmResponse<unknown>['usage']) => boolean },
): ThoughtDesk {
  const timeoutMs = count(cfg.timeoutMs, BRAIN_DEFAULTS.timeoutMs, 'timeoutMs');
  const maxOutputTokens = count(cfg.maxOutputTokens, BRAIN_DEFAULTS.maxOutputTokens, 'maxOutputTokens');
  const maxThoughts = count(cfg.maxThoughts, BRAIN_DEFAULTS.maxThoughts, 'maxThoughts');
  const maxOpen = count(cfg.maxOpen, BRAIN_DEFAULTS.maxOpen, 'maxOpen');
  const thoughts: Thought[] = [];
  let spent = false;
  let waiters: (() => void)[] = [];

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

  const open = (): Thought[] => thoughts.filter((thought) => thought.closed === undefined);
  const canAsk = (): boolean => !spent && thoughts.length < maxThoughts && open().length < maxOpen;

  const stop = (thought: Thought): void => {
    thought.call?.abort();
    thought.call = undefined;
    if (thought.deadline !== undefined) clearTimeout(thought.deadline);
    thought.deadline = undefined;
  };

  const fail = (thought: Thought, failure: NonNullable<ThoughtRecord['failure']>): void => {
    stop(thought);
    thought.status = 'failed';
    thought.failure = failure;
    thought.answeredAtMs = deps.clock.now();
    emit('failed', thought, thought.answeredAtMs - thought.askedAtMs);
    wake();
  };

  /** Starts (or starts again, with the details so far) the brain call of one thought. */
  const run = (thought: Thought): void => {
    thought.call?.abort();
    const call = new AbortController();
    thought.call = call;
    thought.status = 'thinking';
    thought.found = undefined;
    thought.answer = undefined;
    thought.failure = undefined;
    thought.answeredAtMs = undefined;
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
    void (async () => {
      let extra: ContentPart[] = [];
      if (cfg.context) {
        try {
          extra = brainHookParts(await cfg.context([thought.question, ...thought.details].join('\n'), thought.turn));
        } catch {
          // Nothing is added: the brain thinks with what the front saw.
        }
      }
      if (!live()) return;
      const context: ContentPart[] = [
        systemNotice(BRAIN_TASK_NOTICE),
        ...thought.seen,
        ...extra,
        brainPart(`Question: ${thought.question}`),
        ...thought.details.map((text) => ({ type: 'text' as const, text, origin: 'party' as const })),
      ];
      let response: LlmResponse<BrainAnswer>;
      try {
        response = await cfg.llm.generate({
          input: buildModelInput(deps.rules(), context),
          history: thought.history,
          schema: BrainAnswerSchema,
          maxOutputTokens,
          timeoutMs: Math.max(1, thought.deadlineAt - deps.clock.now()),
          signal: call.signal,
          noTools: NO_TOOLS,
        });
      } catch (error) {
        if (!live()) return;
        fail(thought, error instanceof LlmError && error.kind === 'timeout' ? 'timeout' : 'model');
        return;
      }
      if (deps.charge(response.usage)) spent = true;
      if (!live()) return;
      // Parsed again here: an adapter's word that the value passed the schema is not enough.
      const parsed = BrainAnswerSchema.safeParse(response.value);
      if (!parsed.success || parsed.data.answer.trim() === '') return fail(thought, 'model');
      stop(thought);
      thought.status = 'answered';
      thought.found = parsed.data.found;
      thought.answer = parsed.data.answer.trim();
      thought.answeredAtMs = deps.clock.now();
      emit('answered', thought, thought.answeredAtMs - thought.askedAtMs);
      wake();
    })();
  };

  const close = (thought: Thought, closed: NonNullable<ThoughtRecord['closed']>): void => {
    if (thought.closed !== undefined) return;
    const thinking = thought.status === 'thinking';
    // A thought let go while it still runs runs on, so the operator gets its answer; a moot one stops.
    if (closed === 'dropped') stop(thought);
    thought.closed = closed;
    emit(closed, thought);
    if (closed === 'dropped' && thinking) {
      thought.status = 'failed';
      wake();
    }
  };

  const forTurn = (): BrainTurn => {
    const pending = open();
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
    if (pending.length > 0) parts.push(systemNotice(OPEN_NOTICE));
    if (offered !== undefined) {
      parts.push(systemNotice(head?.status === 'failed' ? failedNotice(offered) : readyNotice(offered)));
    }
    parts.push(systemNotice(canAsk() ? THINK_NOTICE : NO_THINK_NOTICE));
    return Object.freeze({ parts: Object.freeze(parts), ...(offered === undefined ? {} : { offered }) });
  };

  const apply = (decision: ThoughtDecision | null | undefined, ctx: BrainApply): void => {
    const ids = (list: readonly string[] | undefined): Set<string> => new Set((list ?? []).slice(0, THOUGHT_CAPS.ids));
    const byId = (id: string): Thought | undefined =>
      thoughts.find((thought) => thought.id === id && thought.closed === undefined);
    // Moot first, then new details: a thought the other party changed is never told or given up as it was.
    for (const id of ids(decision?.drop)) {
      const thought = byId(id);
      if (thought) close(thought, 'dropped');
    }
    const said = ctx.party.trim();
    for (const id of ids(decision?.add)) {
      const thought = byId(id);
      if (!thought || said === '') continue;
      if (thought.details.length >= THOUGHT_DETAILS_MAX || spent) {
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
      const thought: Thought = {
        id: `t${thoughts.length + 1}`,
        question,
        status: 'thinking',
        details: [],
        askedAtMs: deps.clock.now(),
        offered: 0,
        turn: ctx.turn,
        seen: Object.freeze([...ctx.seen]),
        history: ctx.history,
        deadlineAt: deps.clock.now() + timeoutMs,
      };
      thoughts.push(thought);
      emit('asked', thought);
      run(thought);
    }
  };

  return Object.freeze({
    forTurn,
    apply,
    list: () => Object.freeze(thoughts.map(record)),
    settled: () =>
      new Promise<readonly ThoughtRecord[]>((resolve) => {
        waiters.push(() => resolve(Object.freeze(thoughts.map(record))));
        wake();
      }),
  });
}
