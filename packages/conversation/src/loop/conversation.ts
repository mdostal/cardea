// The conversation turn loop (s1-engine-turn-loop, D31). Every channel and
// voice runtime calls `handler` once per turn. The rules in this file hold in
// code, outside the model (D38, D42):
// - tool-free: every model call carries the no-tools marker and no tool field;
// - rules immutable: `ModelInput.rules` is a configured `TrustedRules`
//   object on every call (`rules`, or one of the fixed `rulesChoice.texts`); party, memory and engine text reach the model only
//   as origin-tagged context parts or as history;
// - guard before output: a model reply passes the `OutputGuard`, then the
//   limit counter, before the one `reply` event leaves; there are no partials;
// - targets are ids: a forward survives only to an id in `allowedTargets`,
//   anything else becomes `take_message`.
// The engine knows `forward`, `take_message` and `end` only as generic
// actions. Screening belongs to the application's `ActionGate`.

import {
  type HistoryMessage,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  startsEarly,
} from '../llm.js';
import { memoryPart } from '../parts.js';
import type { TrustedRules } from '../rules.js';
import { normaliseText } from '../safety/normalise.js';
import {
  type ConversationLimits,
  type ConversationMonitor,
  type GuardContext,
  type GuardVerdict,
  type MonitorEvent,
  type OutputGuard,
  validateLimits,
} from '../safety-types.js';
import type { NoToolsMarker } from '../trust/no-tools.js';
import type { ContactRef, ContentPart, ReplyEvent, Turn, TurnHandler } from '../turn.js';
import {
  ActionSchema,
  DECISION_CAPS,
  type DecisionAction,
  type ModelDecision,
  modelDecisionSchema,
  ThoughtfulDecisionSchema,
  type TurnDecision,
  TurnDecisionSchema,
} from './actions.js';
import { type BrainConfig, type BrainTurn, createThoughtDesk, NOT_YET_NOTICE, type ThoughtRecord } from './brain.js';
import { GOODBYE_WAIT_MS, mayBeLeaving, onlyAMoment, onlyGoodbye, onlyParting, saysGoodbye } from './goodbye.js';
import { beforeParting, createHoldingLines } from './holding.js';
import { costUnits, createLimitCounter } from './limit-counter.js';
import { buildModelInput, systemNotice } from './model-input.js';
import { asksForAMoment, createQuietWatch, type QuietLines } from './quiet.js';
import {
  type ActionGate,
  type Clock,
  type ConversationCounters,
  type ConversationOutcome,
  type ConversationState,
  type GateHold,
  isHold,
  type TargetRef,
} from './types.js';
import { withinLength } from './within-length.js';
import { wordsAhead } from './words-ahead.js';

/** The most characters one memory value may bring into the model's context. */
export const MEMORY_PART_MAX_CHARS = 4000;

/** The most characters of `memory` parts the `context` hook may bring into one model call, all together. */
export const CONTEXT_HOOK_MAX_CHARS = 2000;

/**
 * The most characters of `system_notice` parts the hook may bring into one model call. Counted apart from the
 * memory: the application's own notices (the free times of a calendar) are never crowded out by it (PANT-3880).
 */
export const CONTEXT_NOTICES_MAX_CHARS = 6000;

/** The most characters the `rememberedContext` hook may bring into one model call, all its parts together. */
export const REMEMBERED_MAX_CHARS = 8000;

/** How long one model call may take unless the config says otherwise; the adapter enforces it. */
export const DEFAULT_MODEL_TIMEOUT_MS = 8000;

/**
 * How long the one retry after a timed-out model call may take unless the config says otherwise (PANT-3706):
 * short, so the first wait and the retry together stay inside the time a caller will wait on a line.
 */
export const DEFAULT_MODEL_RETRY_TIMEOUT_MS = 4000;

const NO_TOOLS: NoToolsMarker = Object.freeze({ __noTools: true });

const REPHRASE_NOTICE =
  'Your reply repeated an earlier answer word for word. Answer the current question truthfully in different words. Set action to null.';

const REWORD_NOTICE =
  'That reply was not said: it repeated text you must not read out, or named a figure or a promise you may not give. Answer the last thing they said in one or two short sentences, in your own words, without those. Set action to null.';

const EARLY: EarlyAsk = Object.freeze({ early: true });

const REPAIR_NOTICE = 'The previous answer did not match the required format. Answer again in the required format.';

/** The operator's fixed lines. The engine speaks them as written, without the model and without the guard. */
export interface ScriptedLines {
  /** After the first model failure in a row, asking the other party to say it once more. */
  apology: string;
  /**
   * After the first model failure in a row on a turn that gave something to take down (a contact detail,
   * a message), as the `failedTurn` hook decides: confirms it was noted instead of asking for it again
   * (PANT-3706). The apology when absent.
   */
  noted?: string;
  /** When a limit is breached; the conversation then ends. */
  limit: string;
  /** In place of a reply the guard or the monitor refused. */
  refusal: string;
  /** Neutral redirect when the model repeats itself and cannot rephrase. */
  replyRedirect?: string;
  /** In place of the model's line when its forward was turned into a message, so nobody is told they are being connected. */
  notForwarded?: string;
  /** In place of the model's line when it selects an option id that was not offered for this turn. */
  invalidSelection?: string;
  /** When the conversation hands off to a message: a second model failure, or a monitor handoff. */
  handoff: string;
  /**
   * In place of the model's line when the gate withheld its action, so a line written for an action that
   * did not happen (a goodbye before an end) is not said. Absent or empty: nothing is said for that turn.
   */
  withheld?: string;
  /** In place of a reply with no words in it (PANT-2780); the apology when absent. The conversation goes on. */
  emptyReply?: string;
  /** In place of a reply with no words that also ends the conversation, by the action it ends with (PANT-2780). */
  emptyClose?: Partial<Record<DecisionAction['type'], string>>;
  /** In place of a reply `groundReply` left no words of (PANT-4274); `emptyReply` when absent. The conversation goes on. */
  ungrounded?: string;
  /** In place of a reply that was only another holding line (PANT-3537). */
  keepTalking?: string;
  /** Added to a closing line that leaves a question open without saying so (PANT-3537). */
  stillOpen?: string;
}

/** Read-only memory for one contact. The engine never writes memory. */
export interface ConversationMemory {
  get(key: string, opts: { contact: ContactRef }): Promise<unknown | undefined>;
}

/** Everything one conversation needs; all time comes from `clock`. */
export interface ConversationConfig {
  rules: TrustedRules;
  /**
   * For an application whose situation changes during a conversation: the finished rules it may switch
   * between, and which of them holds now, read at each model call. A pick that is not one of `texts`
   * counts as `rules`, so no rules can be made up while the conversation runs. The application decides
   * from facts of its own, never from what anybody says.
   */
  rulesChoice?: { texts: readonly TrustedRules[]; pick(): TrustedRules };
  limits: ConversationLimits;
  llm: LlmAdapter;
  guard: OutputGuard;
  clock: Clock;
  /** The only ids a forward may name. Labels reach the model as data. */
  allowedTargets: readonly TargetRef[];
  /**
   * The only option ids a `select` action may name on this turn. Any id not in the list is dropped
   * like an unknown forward target.
   */
  allowedOptions?: (state: Readonly<ConversationState>) => readonly string[];
  /**
   * Handles a valid `select` action. Returns the fixed line the engine should speak, and whether
   * the conversation ends (`end !== false`) or continues (`end: false`).
   */
  onBookingReschedule?: (optionId: string) => Promise<{ say: string; end?: boolean }>;
  onSelect?: (
    optionId: string,
    state: Readonly<ConversationState>,
  ) => Promise<{ say: string; end?: boolean }> | { say: string; end?: boolean };
  /**
   * The offered option a `select` means when its id is not one of `allowedOptions`: a model at times writes the
   * option in words ("tuesday-1000am") in place of its id. `say` is the model's own line. The result is used
   * only when it is an allowed option; undefined leaves the choice as not on offer (PANT-3880).
   */
  resolveOption?: (optionId: string, say: string) => string | undefined;
  /**
   * What to say when a `select` names an option that is not on offer now: the options that are, for example.
   * Returns undefined to fall back to `invalidSelection`. The conversation goes on (PANT-3880).
   */
  onInvalidSelect?: () => string | undefined;
  /**
   * Handles a valid `send_link` action: the application sends the other party a link (for example to
   * book a time themselves) and returns the fixed line to speak. The conversation always goes on.
   * Without this hook a `send_link` is dropped and the model's line is replaced, so nobody is told a
   * link is on its way.
   */
  onSendLink?: (state: Readonly<ConversationState>) => Promise<{ say: string }> | { say: string };
  gate?: ActionGate;
  /**
   * The keys a fact may have, for example the ids of the application's questions. The model is asked
   * for exactly these. Without them it may use any key, which a provider whose structured output has
   * no open objects (Claude) cannot express: there no fact would ever be recorded.
   */
  factKeys?: readonly string[];
  /**
   * What the other party already stated before this conversation began, for example in the part of the same
   * call that ended. Theirs and untrusted, as every fact is; the application says which it passes on.
   */
  startingFacts?: Readonly<Record<string, string>>;
  /**
   * Whether a fact the model recorded was really stated by the other party, whose lines so far
   * (this turn included) are `said`. A fact it turns down is not recorded, so nothing downstream
   * counts it as an answer. Absent, every fact is kept.
   */
  acceptFact?: (key: string, value: string, said: readonly string[]) => boolean;
  /**
   * A turn the model did not answer (a timeout or another failure), after its retry (PANT-3706): the facts
   * the application reads from the other party's own words in it (an email address, a phone number), kept
   * as a model's would be (through `acceptFact`), and whether the turn gave something to take down, so the
   * `noted` line is said instead of the apology. Read from what the party said, never from the model.
   */
  failedTurn?: (
    party: string,
    state: Readonly<ConversationState>,
  ) => { facts?: Readonly<Record<string, string>>; noted?: boolean } | undefined;
  /**
   * What to say instead of forwarding when a forward to a configured target was turned down, for
   * example the question the gate still needs answered. The conversation then goes on. With no
   * line, or without this hook, the turned-down forward becomes a message as before.
   */
  askBeforeForward?: (state: Readonly<ConversationState>) => string | undefined;
  /**
   * What to say instead of ending with a message the model took, for example one more ask for a number or
   * an email when the message has none (PANT-3423). Asked at most once per conversation: the next
   * take_message ends the call whatever the other party said. With no line, or without this hook, the
   * message ends the call as before.
   */
  askBeforeMessage?: (
    state: Readonly<ConversationState>,
    message: Readonly<Record<string, string>>,
    /** What the other party said this turn, which the history of `state` does not hold yet. */
    party: string,
  ) => string | undefined;
  /**
   * What the conversation ends with when the other party said goodbye, or hung up (PANT-4295). Nothing is asked of
   * them then, by the application's hooks or by a fixed line; the reply is a goodbye. `proposed` is the action of
   * this turn, else a message the model took earlier that still waited for one more answer, else null. Undefined
   * leaves things as they would be without this hook.
   */
  onLeaving?: (
    state: Readonly<ConversationState>,
    how: 'goodbye' | 'hung_up',
    proposed: DecisionAction | null,
  ) => DecisionAction | undefined;
  /** Structured turn outcomes, without model or party text. */
  /**
   * Ask the model once more, with the reason, when the guard refuses its reply, before the refusal line is said
   * (PANT-4802). The second reply passes the same guard. Off by default: the application says where it helps.
   */
  rewordRefused?: boolean;
  onSignal?: (signal: 'refused' | 'ask_again') => void;
  /**
   * The application's own note on where the conversation stands, added to every model call as a
   * `system_notice` part. It must hold no text the other party stated: a notice is the engine's or
   * the application's word, so caller text in it would lose its `party` origin. `party` is what the
   * other party said this turn, for the application to read; it is never copied into the notice.
   */
  progressNotice?: (state: Readonly<ConversationState>, party: string, early?: EarlyAsk) => string | undefined;
  /**
   * The application's check of the model's own words before anything else is done with them, whatever action they come
   * with, and again when the model says a line anew (PANT-4274). It may only take text out. A hook that fails leaves the
   * reply as it was.
   */
  groundReply?: (text: string, party: string) => string;
  /**
   * The application's last word on a reply that keeps the conversation going (no action), after the
   * guard and every fixed line the engine chose: for example taking out a question the application
   * holds back this turn (PANT-3001). It may only take text out or put a fixed line of its own in; it
   * never adds words of the model's or the other party's. It sees the state with this turn's facts and
   * `party`, what the other party said this turn. A hook that fails leaves the reply as it was.
   */
  shapeReply?: (text: string, state: Readonly<ConversationState>, party: string) => string;
  /**
   * Told of the first sentence of a reply while the model still writes the rest (PANT-4120), once a turn at most and only
   * by a model that `streams`, so that a voice can start making the sound. NOTHING HAS CHECKED THESE WORDS: they may not
   * be played, shown or kept. The `reply` event stays the only thing that is said, and it may begin differently.
   */
  onWordsAhead?: (words: string) => void;
  /**
   * What the application adds to the model's context for this turn only, asked once per turn before
   * the model. The parts are data: only text parts of origin `memory` or `system_notice` are taken,
   * up to `CONTEXT_HOOK_MAX_CHARS` in total; any other part is dropped. A hook that fails adds nothing.
   */
  context?: (turn: Turn, early?: EarlyAsk) => Promise<readonly ContentPart[]>;
  /**
   * Remembered caller context (earlier conversations and recalled passages) for this turn only,
   * with its own `REMEMBERED_MAX_CHARS` budget separate from `context` (public answers / account records).
   * Only text parts of origin `memory` are taken, in order, up to `REMEMBERED_MAX_CHARS`; trailing
   * parts (passages first, then earlier conversations) are dropped when they do not fit. A hook
   * that fails adds nothing.
   */
  rememberedContext?: (turn: Turn, early?: EarlyAsk) => Promise<readonly ContentPart[]>;
  monitor?: ConversationMonitor;
  memory?: ConversationMemory;
  /** The memory keys read for this contact when the conversation starts. */
  memoryKeys?: readonly string[];
  /** What a memory value is called in the model's context, by its key; the key itself when it is not here. */
  memoryLabels?: Readonly<Record<string, string>>;
  /**
   * Answers code reads from what the party said, for the ones the model did not record on that turn (PANT-4142).
   * `history` does not hold the turn yet, so its last line is what the party is answering. Kept like the model's.
   */
  heardFacts?: (party: string, state: Readonly<ConversationState>) => Readonly<Record<string, string>>;
  scriptedLines: ScriptedLines;
  /** What a party that went quiet hears before the silence limit ends the conversation (PANT-4143); absent: nothing. */
  quiet?: QuietLines;
  /** Texts the guard protects (for example the rules text); passed through for guards that use them. */
  protectedTexts?: readonly string[];
  /** Per model call; defaults to `DEFAULT_MODEL_TIMEOUT_MS`. */
  modelTimeoutMs?: number;
  /** The one retry after a timed-out model call; defaults to `DEFAULT_MODEL_RETRY_TIMEOUT_MS`, never above `modelTimeoutMs`. */
  modelRetryTimeoutMs?: number;
  /**
   * A second, slower model that thinks in the background while the conversation goes on (PANT-2904):
   * the front model may hand it a question, and its answer is folded into a later turn as
   * `origin: "brain"` data. Absent: the conversation runs at one speed, as before.
   */
  brain?: BrainConfig;
  /**
   * Lets `anticipate` start the model before a turn is final (PANT-3435). It costs extra model calls,
   * so it is off unless set, and it needs a model that starts early (`createEarlyModel` innermost, and
   * `early` on every wrapper); without one `anticipate` does nothing.
   */
  early?: boolean;
}

/**
 * Passed to `progressNotice`, `context` and `rememberedContext` when the engine asks for a turn that is
 * not final yet (PANT-3435). The hook gives the parts it would give for that turn and does nothing it
 * does once a turn is final: it consumes no one-shot notice, starts no lookup and writes nothing.
 */
export interface EarlyAsk {
  early: true;
}

/**
 * A line exchanged while the model is not the one answering: a turn of the other party, or what was
 * said to them. `counted` marks a party turn that already went through `handler`, which counted it,
 * and was aborted before it was answered.
 */
export type ExchangedLine = { party: Turn; counted?: boolean } | { said: string };

/** One live conversation with one contact. */
export interface Conversation {
  readonly sessionId: string;
  readonly handler: TurnHandler;
  /** Aborts when the conversation ends; aborting it stops an in-flight model call. */
  readonly signal: AbortSignal;
  /** Checks silence and duration; the channel or runtime polls it. Returns the breach verdict, once. */
  tick(): GuardVerdict | undefined;
  /**
   * The line to say now to a party that went quiet (`ConversationConfig.quiet`), once until they speak again. The
   * runtime asks after each `tick` that ended nothing, and says it; it is in the history from here on.
   */
  quietLine(): string | undefined;
  /** The caller cut the last reply short; history keeps only what was heard. */
  noteInterrupted(heardText: string): void;
  /**
   * Somebody is speaking right now, either side: the silence limit counts from here. The channel or
   * runtime calls it while a line is being spoken and while the other party is still talking; the
   * engine cannot see either. Nothing else changes, and the duration limit keeps counting.
   */
  noteActivity(): void;
  /**
   * Adds a line exchanged outside a model turn to the history, as it happens: the other party's as
   * `party`, whatever was said to them as `assistant`. The model is not called, and the line is
   * history only: never a rule, a notice or a context part. The limits and the monitor see a party
   * line as they see any turn, except what `hold` sets aside; a verdict that ends the conversation ends it here too and is
   * returned, with the line to close with in `outcome().finalLine`. Ignored once the conversation ended.
   */
  noteExchange(line: ExchangedLine): GuardVerdict | undefined;
  /**
   * Asks the model whether it has something to say that nobody asked for; `turn` is what was said last and `notice`
   * says what is wanted. Undefined unless the model's own words passed the output guard with no action beside them: a
   * failure, a refusal or a limit never becomes a fixed line here, and never ends the conversation. Only its cost is
   * counted. Nothing enters the history: the application adds both lines with `noteExchange` once it was said.
   */
  aside(turn: Turn, notice: string, signal: AbortSignal): Promise<string | undefined>;
  /**
   * A person answers in place of the model (`true`), or the model again (`false`). The silence and
   * turn limits are the model's: while a person holds the conversation, silence is not counted and a
   * party line counts toward neither the turn limit nor the monitor's turn checks. The duration and
   * DTMF limits still apply. Back with the model, silence counts from then.
   */
  hold(held: boolean): void;
  outcome(): ConversationOutcome | undefined;
  state(): Readonly<ConversationState>;
  /** Ends the conversation from outside; returns the outcome, or the existing one when it had already ended. */
  end(cause: ConversationOutcome['cause']): ConversationOutcome;
  /**
   * The other party went quiet after `turn`, which may still be their whole turn (PANT-3435). With
   * `early` set, the model starts on it now; the turn's own call uses that answer only when its request
   * is the same, and nothing is done or said before the turn reaches `handler`. A dropped call counts in
   * the budget. Ignored while a turn is being answered, while a person holds the conversation, once it
   * ended, and for any turn that is not text only.
   */
  anticipate(turn: Turn): void;
  /** The brain's thoughts so far, oldest first; none without a brain. Their text is untrusted. */
  thoughts(): readonly ThoughtRecord[];
  /**
   * The thoughts once none is still thinking. A thought runs on after the conversation ends, until it
   * is answered or its deadline passes, so the operator gets its answer.
   */
  settled(): Promise<readonly ThoughtRecord[]>;
}

const ABORTED = Symbol('aborted');

/** Resolves with the promise, or with `ABORTED` as soon as the signal fires; the abandoned promise is silenced. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.resolve(ABORTED);
  }
  let onAbort = (): void => {};
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    onAbort = () => resolve(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  promise.catch(() => {});
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

/** What a throwing monitor counts as: hand off to a message. */
const MONITOR_FAILED: GuardVerdict = Object.freeze({ verdict: 'handoff', reason: 'policy_violation' });

const TAKE_MESSAGE: DecisionAction = Object.freeze({ type: 'take_message', message: Object.freeze({}) });
const END_NO_FIT: DecisionAction = Object.freeze({ type: 'end', reason: 'no_fit' });
/** A reply that asks the caller something: a question mark, or a request worded without one. */
const ASKS = /\?|\b(?:let me know|tell me|may i have|could you|can you|please (?:share|give|send|provide))\b/i;

/** A reply that asks how to reach the other party. */
const CONTACT_ASK = /\b(?:number|e-?mail|reach (?:you|them)|contact)\b/i;

/** A closing line that says something is still to come. */
const SAYS_OPEN =
  /\b(?:(?:get|come|be|go) back|follow(?:ing)? up|let you know|hear (?:back|from)|in touch|still open|owe you)\b/i;

/** Closing lines that may be asked again for what is still open, and questions held back from a close, with a brain. */
const NOT_YET_MAX = 2;

/** They are going: nothing is asked again, and the call may close. */
const LEAVING =
  /\b(?:good ?bye|bye|(?:have|got|need) to (?:go|run|leave|jump)|gotta (?:go|run)|that(?:'s| is|’s) (?:all|it|everything)|nothing else|talk (?:later|soon)|have a (?:good|nice|great) (?:day|one|evening|afternoon|weekend))\b/i;

/** They ask for a call back and say on what: that settles the call, whatever is still being thought about (PANT-3627). */
const asksToBeCalledBack = (party: string): boolean =>
  /\b(?:(?:call|ring|phone|text|email|e-mail) (?:me|us)(?: back)?|get back to (?:me|us)|call ?back)\b/i.test(party) &&
  /(?:\d[\s().,-]*){7}|\S@\S/.test(party);

/** An action that ends the conversation, unless the other party asked to end it. */
const closesCall = (action: DecisionAction | null): boolean =>
  action?.type === 'take_message' || (action?.type === 'end' && action.reason !== 'caller_request');

/** The history line for a party turn: its text, with DTMF digits marked as keypad input. */
function partyLine(turn: Turn): string {
  return turn.parts
    .map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? `[keypad ${part.digits}]` : ''))
    .filter((text) => text.length > 0)
    .join(' ');
}

/** The decision without the facts the model had nothing to say about. */
function withoutBlankFacts(decision: ModelDecision): unknown {
  if (typeof decision?.facts !== 'object' || decision.facts === null) return decision;
  const stated = Object.entries(decision.facts).filter(([, value]) => value !== null && value !== undefined);
  return { ...decision, facts: Object.fromEntries(stated) };
}

function memoryText(label: string, value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof text !== 'string') return undefined;
  return `${label}: ${text}`.slice(0, MEMORY_PART_MAX_CHARS);
}

/** The hook's parts the turn may use: text of origin `memory` or `system_notice`, whole, each within its budget. */
export function hookParts(given: unknown): ContentPart[] {
  if (!Array.isArray(given)) return [];
  const kept: ContentPart[] = [];
  const left = { memory: CONTEXT_HOOK_MAX_CHARS, system_notice: CONTEXT_NOTICES_MAX_CHARS };
  for (const part of given as (ContentPart | undefined)[]) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue;
    if (part.origin !== 'memory' && part.origin !== 'system_notice') continue;
    if (part.text.length > left[part.origin]) continue;
    left[part.origin] -= part.text.length;
    // A fresh part with these fields only: what the hook keeps a reference to cannot change the input.
    kept.push(part.origin === 'memory' ? memoryPart(part.text) : systemNotice(part.text));
  }
  return kept;
}

/** Remembered parts for this turn: text of origin `memory` only, whole, within `REMEMBERED_MAX_CHARS`. */
function rememberedHookParts(given: unknown): ContentPart[] {
  if (!Array.isArray(given)) return [];
  const kept: ContentPart[] = [];
  let left = REMEMBERED_MAX_CHARS;
  for (const part of given as (ContentPart | undefined)[]) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue;
    if (part.origin !== 'memory') continue;
    if (part.text.length > left) continue;
    left -= part.text.length;
    kept.push(memoryPart(part.text));
  }
  return kept;
}

/**
 * Creates a conversation for one contact. Reads the configured memory keys
 * for this contact only, once, before the first turn; memory values reach the
 * model only as `origin: "memory"` context parts.
 */
export async function createConversation(
  cfg: ConversationConfig,
  init: { sessionId: string; contact: ContactRef },
): Promise<Conversation> {
  const { sessionId, contact } = init;
  const limits = validateLimits(cfg.limits);
  const counter = createLimitCounter(limits);
  const lines = Object.freeze({ ...cfg.scriptedLines });
  const allowed = new Set(cfg.allowedTargets.map((target) => target.id));
  const guardContext: GuardContext = Object.freeze({ sessionId, contact, limits });
  const timeoutMs = cfg.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const retryTimeoutMs = Math.min(timeoutMs, cfg.modelRetryTimeoutMs ?? DEFAULT_MODEL_RETRY_TIMEOUT_MS);
  const session = new AbortController();
  const onWordsAhead = cfg.llm.streams === true ? cfg.onWordsAhead : undefined;
  const schema = modelDecisionSchema(cfg.factKeys, {
    thought: cfg.brain !== undefined,
    sayFirst: onWordsAhead !== undefined,
  });
  const decisionSchema = cfg.brain === undefined ? TurnDecisionSchema : ThoughtfulDecisionSchema;

  const choices: ReadonlySet<TrustedRules> = new Set(cfg.rulesChoice?.texts);
  const rulesNow = (): TrustedRules => {
    const picked = cfg.rulesChoice?.pick();
    return picked !== undefined && choices.has(picked) ? picked : cfg.rules;
  };

  const memoryParts: ContentPart[] = [];
  if (cfg.memory) {
    for (const key of cfg.memoryKeys ?? []) {
      let value: unknown;
      try {
        value = await cfg.memory.get(key, { contact });
      } catch {
        continue; // A memory that cannot be read is left out; the conversation runs without it.
      }
      if (value === undefined) continue;
      const text = memoryText(cfg.memoryLabels?.[key] ?? key, value);
      if (text !== undefined) memoryParts.push(memoryPart(text));
    }
  }
  const targetsNotice = systemNotice(
    cfg.allowedTargets.length === 0
      ? 'No forward targets are configured.'
      : `Forward target ids: ${cfg.allowedTargets.map((t) => `${t.id} (${t.label})`).join('; ')}`,
  );

  const startedAt = cfg.clock.now();
  let lastActivity = startedAt;
  let activeTurns = 0;
  /** A person answers in place of the model (`hold`). */
  let held = false;
  let turns = 0;
  let consecutiveFailures = 0;
  /**
   * The model did not answer the party's last turn (the apology asked them to say it once more, or the noted
   * line took it down): their next turn repeating it is natural, not a loop (PANT-3706).
   */
  let askedAgain = false;
  let heldQuestions = 0;
  /** Closing decisions asked again because something was still open (PANT-3537). */
  let notYet = 0;
  let askedBeforeMessage = false;
  /** A message the model took that still waited for one more answer: they may leave before they give it. */
  let waiting: DecisionAction | null = null;
  /** What the conversation ends with once it is quiet after a goodbye (PANT-4295); anything they say takes it back. */
  let leavesWith: DecisionAction | undefined;
  let current: ConversationOutcome | undefined;
  const quiet = createQuietWatch(cfg.quiet, limits.maxSilenceMs);
  const history: HistoryMessage[] = [];
  const facts: Record<string, string> = Object.fromEntries(
    Object.entries(cfg.startingFacts ?? {}).slice(0, DECISION_CAPS.factCount),
  );
  const counters: ConversationCounters = {
    dtmf: 0,
    outputChars: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUnits: 0,
    repeatedReplies: 0,
    modelFailures: 0,
    forwardsDowngraded: 0,
  };

  const state = (): Readonly<ConversationState> =>
    Object.freeze({
      turns,
      counters: Object.freeze({ ...counters }),
      facts: Object.freeze({ ...facts }),
      history: Object.freeze(history.map((line) => Object.freeze({ ...line }))),
      ended: current !== undefined,
    });

  // The brain's usage is in the counters, but its limit is its own (`BrainConfig.maxCostUnits`): thinking
  // too much stops the thinking, never the conversation (PANT-3537).
  const brain =
    cfg.brain === undefined
      ? undefined
      : createThoughtDesk(cfg.brain, {
          rules: rulesNow,
          clock: cfg.clock,
          charge: (usage) => {
            counters.inputTokens += usage.inputTokens;
            counters.outputTokens += usage.outputTokens;
            counters.costUnits += costUnits(usage);
          },
        });
  const holding = brain === undefined ? undefined : createHoldingLines();

  const finish = (
    action: DecisionAction,
    cause: ConversationOutcome['cause'],
    verdict?: GuardVerdict,
    finalLine?: string,
  ): ConversationOutcome => {
    current ??= Object.freeze({
      action,
      cause,
      ...(verdict ? { verdict } : {}),
      ...(finalLine !== undefined ? { finalLine } : {}),
    });
    brain?.over();
    return current;
  };

  const replyEvent = (text: string): ReplyEvent => ({
    type: 'reply',
    // The engine's own words; `system_notice` is the origin for text the engine produced.
    reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
  });

  /** A verdict that closes the conversation: the line to speak and the action to record. */
  const closing = (verdict: GuardVerdict): { line: string; action: DecisionAction } | undefined => {
    switch (verdict.verdict) {
      case 'end':
        return { line: lines.limit, action: END_NO_FIT };
      case 'handoff':
      case 'restart': // No session factory in this slice: a restart degrades to a message (D38).
        return { line: lines.handoff, action: TAKE_MESSAGE };
      default:
        return undefined;
    }
  };

  /** The verdict that acts: one that closes the conversation before a `refuse`; `allow` and no opinion never act. */
  const merge = (...verdicts: (GuardVerdict | undefined)[]): GuardVerdict | undefined =>
    verdicts.find((v) => v !== undefined && closing(v) !== undefined) ??
    verdicts.find((v) => v !== undefined && v.verdict !== 'allow');

  /**
   * Asks the monitor. A monitor that throws fails closed: the conversation
   * hands off with the scripted line and a message, whatever the event was.
   */
  const observe = (event: MonitorEvent): GuardVerdict | undefined => {
    if (!cfg.monitor) return undefined;
    try {
      return cfg.monitor.observe(event);
    } catch {
      return MONITOR_FAILED;
    }
  };

  /**
   * Validates a proposed action: forward only to a configured id, then the gate, then the same check again.
   * `null` when the gate withheld it, a hold when it comes too early.
   */
  const validate = (proposed: DecisionAction): DecisionAction | GateHold | null => {
    const check = (action: DecisionAction): DecisionAction => {
      if (!ActionSchema.safeParse(action).success) return TAKE_MESSAGE;
      if (action.type === 'forward' && !allowed.has(action.targetId)) {
        counters.forwardsDowngraded += 1;
        return TAKE_MESSAGE;
      }
      return action;
    };
    const action = check(proposed);
    if (!cfg.gate) return action;
    try {
      const gated = cfg.gate(action, state());
      return gated === null || isHold(gated) ? gated : check(gated);
    } catch {
      return TAKE_MESSAGE; // A failing gate never lets an action through unchecked.
    }
  };

  /** Counts a party turn, the elapsed time and its DTMF digits, and asks the monitor about it. */
  const countTurn = (turn: Turn): { limitBreach?: GuardVerdict; monitorVerdict?: GuardVerdict } => {
    const now = cfg.clock.now();
    lastActivity = now;
    turns += 1;
    quiet.heard(partyLine(turn));
    // A line a person answers is not the model's turn: only the duration and the DTMF digits count.
    const limitVerdicts: (GuardVerdict | undefined)[] = [
      held ? undefined : counter.note({ type: 'turn' }),
      counter.note({ type: 'elapsed', ms: now - startedAt }),
    ];
    const repeatAsked = askedAgain;
    askedAgain = false;
    const monitorVerdicts: (GuardVerdict | undefined)[] = held
      ? []
      : [observe({ type: 'turn', sessionId, turn, ...(repeatAsked ? { repeatAsked: true } : {}) })];
    for (const part of turn.parts) {
      if (part.type !== 'dtmf') continue;
      monitorVerdicts.push(observe({ type: 'dtmf', sessionId, digits: part.digits }));
      for (const _digit of part.digits) {
        counters.dtmf += 1;
        limitVerdicts.push(counter.note({ type: 'dtmf', atMs: now }));
      }
    }
    const limitBreach = merge(...limitVerdicts);
    const monitorVerdict = merge(...monitorVerdicts);
    return { ...(limitBreach ? { limitBreach } : {}), ...(monitorVerdict ? { monitorVerdict } : {}) };
  };

  /** What the model is asked with for a turn: the frozen history as it stands now. */
  const request = (
    parts: ContentPart[],
    maxOutputTokens: number,
    signal: AbortSignal,
    callTimeoutMs = timeoutMs,
  ): LlmRequest<ModelDecision> => ({
    input: buildModelInput(rulesNow(), parts),
    history: Object.freeze(history.map((line) => Object.freeze({ ...line }))),
    schema,
    maxOutputTokens,
    timeoutMs: callTimeoutMs,
    signal,
    noTools: NO_TOOLS,
  });

  /**
   * The context of one model call for `turn`, from the application's hooks, or undefined once `signal`
   * aborted. `early` asks the hooks for the same parts without anything they do once a turn is final
   * (PANT-3435).
   */
  const gather = async (
    turn: Turn,
    party: string,
    now: Readonly<ConversationState>,
    signal: AbortSignal,
    early?: { early: true },
  ): Promise<{ context: ContentPart[]; seen: ContentPart[]; thinking: BrainTurn | undefined } | undefined> => {
    const progress = early ? cfg.progressNotice?.(now, party, early) : cfg.progressNotice?.(now, party);
    let added: ContentPart[] = [];
    if (cfg.context) {
      try {
        const given = await abortable(early ? cfg.context(turn, early) : cfg.context(turn), signal);
        if (given === ABORTED) return undefined;
        added = hookParts(given);
      } catch {
        // Nothing is added: the turn is answered without it.
      }
      if (signal.aborted) return undefined;
    }
    let remembered: ContentPart[] = [];
    if (cfg.rememberedContext) {
      try {
        const given = await abortable(early ? cfg.rememberedContext(turn, early) : cfg.rememberedContext(turn), signal);
        if (given === ABORTED) return undefined;
        remembered = rememberedHookParts(given);
      } catch {
        // Nothing is added: the turn is answered without it.
      }
      if (signal.aborted) return undefined;
    }
    // The brain's thoughts, open and ready, as data; once the conversation is over nothing more is offered.
    const thinking: BrainTurn | undefined = brain?.forTurn();
    const context: ContentPart[] = [
      ...memoryParts,
      ...remembered,
      ...added,
      targetsNotice,
      ...(progress === undefined ? [] : [systemNotice(progress)]),
      ...(thinking?.parts ?? []),
      ...turn.parts,
    ];
    return { context, seen: [...memoryParts, ...remembered, ...added], thinking };
  };

  /** What a party who is leaving leaves behind, by the application's word; a hook that fails changes nothing. */
  const leavingWith = (how: 'goodbye' | 'hung_up', proposed: DecisionAction | null): DecisionAction | undefined => {
    try {
      const action = cfg.onLeaving?.(state(), how, proposed);
      return action === undefined || !ActionSchema.safeParse(action).success ? undefined : action;
    } catch {
      return undefined;
    }
  };

  async function* runTurn(turn: Turn, signal: AbortSignal): AsyncGenerator<ReplyEvent> {
    const party = partyLine(turn);
    const moment = cfg.onLeaving !== undefined && onlyAMoment(party);
    const leaving = cfg.onLeaving !== undefined && !asksForAMoment(party) && saysGoodbye(party);
    /** An end the model chooses on this turn waits for the quiet too. */
    const mayLeave = leavesWith !== undefined || (cfg.onLeaving !== undefined && mayBeLeaving(party));

    /** Ends the conversation with a scripted line: one reply, then the end event. */
    function* close(
      line: string,
      action: DecisionAction,
      cause: ConversationOutcome['cause'],
      verdict?: GuardVerdict,
    ): Generator<ReplyEvent> {
      finish(action, cause, verdict, line);
      history.push({ role: 'party', text: party }, { role: 'assistant', text: line });
      yield replyEvent(line);
      yield { type: 'end', sessionId, reason: verdict?.reason ?? cause };
    }

    /** Speaks a scripted line and keeps the conversation going. */
    function* say(line: string): Generator<ReplyEvent> {
      history.push({ role: 'party', text: party }, { role: 'assistant', text: line });
      yield replyEvent(line);
    }

    // 1. Count the turn, the elapsed time and the DTMF digits; ask the monitor.
    const { limitBreach, monitorVerdict } = countTurn(turn);
    if (limitBreach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', limitBreach);
    if (monitorVerdict) {
      const closes = closing(monitorVerdict);
      if (closes) return yield* close(closes.line, closes.action, 'guard', monitorVerdict);
      cfg.onSignal?.('refused');
      return yield* say(lines.refusal);
    }

    // Nothing is said to somebody who asked for a moment, nor to a thanks after the goodbyes.
    if (moment || (leavesWith !== undefined && onlyParting(party))) {
      if (moment) leavesWith = undefined;
      history.push({ role: 'party', text: party });
      return;
    }
    leavesWith = undefined;

    // 2. Ask the model: rules as configured, then memory, the target ids and this turn's party parts as data.
    // Something worth thinking about starts the deep model now, beside the front and never before it (PANT-3537):
    // its notes are there sooner, and the front knows on this very turn that it is being thought about.
    brain?.begin({
      turn,
      party,
      seen: memoryParts,
      history: Object.freeze([
        ...history.map((line) => Object.freeze({ ...line })),
        Object.freeze({ role: 'party' as const, text: party }),
      ]),
    });
    const gathered = await gather(turn, party, state(), signal);
    if (gathered === undefined) return;
    const { context, thinking } = gathered;
    const offeredParts = gathered.seen;
    const ask = (parts: ContentPart[], maxOutputTokens: number, callTimeoutMs?: number) =>
      abortable(cfg.llm.generate(request(parts, maxOutputTokens, signal, callTimeoutMs)), signal);
    const ahead = onWordsAhead && !leaving ? { onPartial: wordsAhead(onWordsAhead, signal) } : {};
    let response: LlmResponse<TurnDecision> | undefined;
    let failure: LlmError | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // The second attempt repairs a malformed answer, or asks once more, briefly, after a timeout (PANT-3706).
      const timedOut = failure?.kind === 'timeout';
      const parts = attempt === 0 || timedOut ? context : [...context, systemNotice(REPAIR_NOTICE)];
      try {
        const asked = request(parts, limits.maxTokensPerTurn, signal, timedOut ? retryTimeoutMs : undefined);
        const result = await abortable(cfg.llm.generate({ ...asked, ...ahead }), signal);
        if (result === ABORTED || signal.aborted) return;
        // Parsed again here: an adapter's word that the value passed the schema is not enough.
        const parsed = decisionSchema.safeParse(withoutBlankFacts(result.value));
        if (!parsed.success) throw new LlmError('invalid_output', true, 'the answer did not match the decision schema');
        response = {
          ...result,
          value: { ...parsed.data, say: withinLength(parsed.data.say, limits.maxOutputCharsPerTurn) },
        };
        failure = undefined;
        break;
      } catch (error) {
        if (signal.aborted) return;
        failure = error instanceof LlmError ? error : new LlmError('unavailable', false, 'the model adapter failed');
        // Only a malformed answer earns the repair retry, and a timeout one more, shorter ask (PANT-3706).
        if (failure.kind !== 'invalid_output' && failure.kind !== 'timeout') break;
      }
    }
    if (!response) {
      counters.modelFailures += 1;
      consecutiveFailures += 1;
      // What the party gave in the turn nobody answered is still kept, and a line that fits is said: never
      // the refusal, which is for what the receptionist will not do, not for a model that was slow (PANT-3706).
      let failed: ReturnType<NonNullable<ConversationConfig['failedTurn']>>;
      try {
        failed = cfg.failedTurn?.(party, state());
      } catch {
        failed = undefined;
      }
      const said = [...history.filter((line) => line.role === 'party').map((line) => line.text), party];
      for (const [key, value] of Object.entries(failed?.facts ?? {})) {
        if (typeof value !== 'string' || value.trim() === '') continue;
        if (cfg.acceptFact && !cfg.acceptFact(key, value, said)) continue;
        if (key in facts || Object.keys(facts).length < DECISION_CAPS.factCount) facts[key] = value;
      }
      // Somebody who is leaving is not asked to say it once more.
      const goodbye = leaving ? leavingWith('goodbye', waiting) : undefined;
      if (goodbye) {
        leavesWith = goodbye;
        return yield* say(lines.emptyClose?.[goodbye.type] ?? onlyGoodbye(''));
      }
      if (consecutiveFailures >= 2) return yield* close(lines.handoff, TAKE_MESSAGE, 'model_failure');
      askedAgain = true;
      return yield* say(failed?.noted && lines.noted ? lines.noted : lines.apology);
    }
    consecutiveFailures = 0;

    // 3. Count usage: output tokens per turn, cost units over the conversation.
    let turnTokens = 0;
    const charge = ({ usage }: LlmResponse<unknown>) => {
      turnTokens += usage.outputTokens;
      const units = costUnits(usage);
      counters.inputTokens += usage.inputTokens;
      counters.outputTokens += usage.outputTokens;
      counters.costUnits += units;
      return merge(counter.note({ type: 'tokens', count: turnTokens }), counter.note({ type: 'cost', units }));
    };
    const usageBreach = charge(response);
    if (usageBreach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', usageBreach);

    // Closing with a reply ready, or with work on their question still running: asked again, with that said
    // (PANT-3537). Somebody who is leaving is let go, and one more model call that fails changes nothing.
    if (
      brain &&
      notYet < NOT_YET_MAX &&
      closesCall(response.value.action) &&
      !LEAVING.test(party) &&
      !asksToBeCalledBack(party) &&
      brain.unfinished(response.value.thought)
    ) {
      notYet += 1;
      try {
        const result = await ask([...context, systemNotice(NOT_YET_NOTICE)], limits.maxTokensPerTurn);
        if (result === ABORTED || signal.aborted) return;
        turnTokens = 0; // The first answer is not said.
        const breach = charge(result);
        if (breach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', breach);
        const again = decisionSchema.safeParse(withoutBlankFacts(result.value));
        // The same line again is one that code decided on (a limit of the application's): it stands.
        if (again.success && again.data.say.trim() !== '' && again.data.say !== response.value.say) {
          response = {
            ...result,
            value: {
              ...again.data,
              facts: { ...response.value.facts, ...again.data.facts },
              // The line was written not to finish, so it does not.
              // Twice a goodbye: it is let go, rather than leave them with one on an open line.
              action: closesCall(again.data.action) && !LEAVING.test(again.data.say) ? null : again.data.action,
              say: withinLength(again.data.say, limits.maxOutputCharsPerTurn),
            },
          };
        }
      } catch {
        if (signal.aborted) return;
        counters.modelFailures += 1;
      }
    }

    let decision = response.value;
    const said = [...history.filter((line) => line.role === 'party').map((line) => line.text), party];
    const keepFacts = (stated: Readonly<Record<string, string>> | undefined): void => {
      for (const [key, value] of Object.entries(stated ?? {})) {
        if (cfg.acceptFact && !cfg.acceptFact(key, value, said)) continue;
        if (key in facts || Object.keys(facts).length < DECISION_CAPS.factCount) facts[key] = value;
      }
    };
    keepFacts(decision.facts);
    for (const [key, value] of Object.entries(cfg.heardFacts?.(party, state()) ?? {})) {
      if (key in facts || (cfg.acceptFact && !cfg.acceptFact(key, value, said))) continue;
      if (Object.keys(facts).length < DECISION_CAPS.factCount) facts[key] = value;
      // They just answered, and the model did not see it: nothing ends on that.
      if (closesCall(decision.action)) decision = { ...decision, action: null };
    }

    // 4. Validate the action, then run the guard on the whole reply before anything leaves.
    const turnOptions = new Set(cfg.allowedOptions?.(state()) ?? []);
    let invalidSelect = false;
    let gated: DecisionAction | GateHold | null = null;
    if (decision.action) {
      if (decision.action.type === 'select' || decision.action.type === 'booking_reschedule') {
        const { optionId } = decision.action;
        const meant = turnOptions.has(optionId) ? optionId : cfg.resolveOption?.(optionId, decision.say);
        if (
          meant !== undefined &&
          turnOptions.has(meant) &&
          (decision.action.type === 'select' || cfg.onBookingReschedule)
        ) {
          gated = validate({ ...decision.action, optionId: meant });
        } else {
          invalidSelect = true;
        }
      } else if (decision.action.type === 'send_link' && !cfg.onSendLink) {
        invalidSelect = true;
      } else {
        gated = validate(decision.action);
      }
    }
    let action: DecisionAction | null = null;
    if (isHold(gated)) {
      // Right, but too early (PANT-4292): what it said announced something that does not happen, so the application's
      // question is said instead. The model is not asked again.
      decision = { ...decision, say: gated.ask, action: null };
    } else {
      action = gated;
    }
    const grounded = (say: string): string => {
      try {
        return cfg.groundReply?.(say, party) ?? say;
      } catch {
        return say;
      }
    };
    const proposed = decision.say;
    decision = { ...decision, say: grounded(proposed) };
    /** The whole reply was a sentence that may not be said: the model did not lose its words, and nobody is told so. */
    const nothingLeft = decision.say.trim() === '' && proposed.trim() !== '';
    /** The gate withheld the proposed action: the conversation goes on without it. */
    let withheld = decision.action !== null && !invalidSelect && action === null;
    /** The refused reply in other words, or undefined when there is none that may be said. */
    const reworded = async (): Promise<TurnDecision | typeof ABORTED | undefined> => {
      const remaining = limits.maxTokensPerTurn - turnTokens;
      if (remaining <= 0) return undefined;
      try {
        const result = await ask([...context, systemNotice(REWORD_NOTICE)], remaining);
        if (result === ABORTED || signal.aborted) return ABORTED;
        if (charge(result)) return undefined; // The next turn finds the same limit and says so.
        const again = decisionSchema.parse(withoutBlankFacts(result.value));
        const say = grounded(withinLength(again.say, limits.maxOutputCharsPerTurn));
        if (say.trim() === '') return undefined;
        const checked = cfg.guard(replyEvent(say), guardContext);
        if (!('verdict' in checked) || checked.verdict !== 'allow') return undefined;
        return { ...decision, say, action: null };
      } catch {
        if (signal.aborted) return ABORTED;
        counters.modelFailures += 1;
        return undefined;
      }
    };
    let text: string;
    let allowedSpeech = false;
    // Whether the reply is still the model's own words (a fixed line or a hook's line replaces them).
    // Only such a reply may start, add to or tell a thought: the caller heard what the model meant.
    let ownWords = false;
    try {
      const guarded = cfg.guard(replyEvent(decision.say), guardContext);
      if ('verdict' in guarded) {
        if (guarded.verdict === 'allow') {
          text = decision.say;
          allowedSpeech = true;
          ownWords = true;
        } else {
          const closes = closing(guarded);
          if (closes) return yield* close(closes.line, closes.action, 'guard', guarded);
          const again = cfg.rewordRefused === true ? await reworded() : undefined;
          if (again === ABORTED) return;
          if (again !== undefined) {
            // New words, with no action: they were not written for what the gate turned down.
            decision = again;
            withheld = false;
            invalidSelect = false;
            text = again.say;
            allowedSpeech = true;
            ownWords = true;
          } else {
            cfg.onSignal?.('refused');
            text = lines.refusal; // A refused reply is replaced, and its action is dropped.
          }
          action = null;
        }
      } else if (guarded.type === 'reply' && guarded.reply.parts.every((part) => part.type === 'text')) {
        text = guarded.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
      } else {
        throw new TypeError('a guard replaced a reply with something other than a text reply');
      }
    } catch {
      return yield* close(lines.refusal, TAKE_MESSAGE, 'guard', { verdict: 'end', reason: 'policy_violation' });
    }

    if (invalidSelect) {
      const offer = decision.action?.type === 'select' ? cfg.onInvalidSelect?.() : undefined;
      text = offer ?? lines.invalidSelection ?? lines.refusal;
    } else if (
      (decision.action?.type === 'select' || decision.action?.type === 'booking_reschedule') &&
      action?.type === 'take_message'
    ) {
      const ask = leaving ? undefined : cfg.askBeforeForward?.(state());
      if (ask !== undefined) {
        cfg.onSignal?.('ask_again');
        text = ask;
        action = null;
      } else if (lines.notForwarded !== undefined) {
        text = lines.notForwarded;
      }
    } else if (
      (action?.type === 'select' && cfg.onSelect) ||
      (action?.type === 'booking_reschedule' && cfg.onBookingReschedule)
    ) {
      try {
        const selected = await abortable(
          Promise.resolve(
            action.type === 'select'
              ? cfg.onSelect!(action.optionId, state())
              : cfg.onBookingReschedule!(action.optionId),
          ),
          signal,
        );
        if (selected === ABORTED || signal.aborted) return;
        text = selected.say;
        if (selected.end === false) action = null;
      } catch {
        text = lines.handoff;
        action = TAKE_MESSAGE;
      }
    } else if (action?.type === 'send_link' && cfg.onSendLink) {
      try {
        const sent = await abortable(Promise.resolve(cfg.onSendLink(state())), signal);
        if (sent === ABORTED || signal.aborted) return;
        text = sent.say;
        action = null;
      } catch {
        text = lines.handoff;
        action = TAKE_MESSAGE;
      }
    } else if (decision.action?.type === 'send_link' && action?.type === 'take_message') {
      // The gate turned the link down: never in the model's words, which would promise one.
      text = lines.invalidSelection ?? lines.refusal;
      action = null;
    }

    // A forward that was turned down is never announced in the model's words: it would promise a connection.
    if (decision.action?.type === 'forward' && action?.type === 'take_message') {
      const ask = !leaving && allowed.has(decision.action.targetId) ? cfg.askBeforeForward?.(state()) : undefined;
      if (ask !== undefined) {
        cfg.onSignal?.('ask_again');
        text = ask;
        action = null;
      } else if (lines.notForwarded !== undefined) {
        text = lines.notForwarded;
      }
    }

    // They said goodbye: a goodbye is all they get, and what they left is kept (PANT-4295). A put-through or a time
    // they chose in the same breath goes on.
    if (leaving && action?.type !== 'forward' && action?.type !== 'select' && action?.type !== 'booking_reschedule') {
      const done = decision.action?.type === 'select' && !invalidSelect ? decision.action : null;
      const goodbye = leavingWith('goodbye', action?.type === 'take_message' ? action : (waiting ?? action ?? done));
      if (goodbye) {
        action = goodbye.type === 'select' ? { type: 'end', reason: 'completed' } : goodbye;
        // Not the refusal, and not a connection that was announced and does not happen.
        const unfit = text === lines.refusal || (decision.action?.type === 'forward' && text === decision.say);
        const words = unfit || text.trim() === '' ? (lines.emptyClose?.[action.type] ?? '') : text;
        text = withinLength(onlyGoodbye(words), limits.maxOutputCharsPerTurn);
      }
    }

    // The model's line was written for the action the gate withheld: it is not said.
    if (withheld && text !== lines.refusal) {
      text = lines.withheld ?? '';
      if (text === '') {
        history.push({ role: 'party', text: party });
        return;
      }
    }

    // A terminal question needs an answer, even when the model chose end/no_fit.
    if (
      (action?.type === 'end' || action?.type === 'take_message') &&
      heldQuestions < (brain === undefined ? 1 : NOT_YET_MAX) &&
      ASKS.test(text)
    ) {
      heldQuestions += 1;
      if (action.type === 'take_message') waiting = action;
      action = null;
      // A held reply that already asked how to reach them was the one more ask (PANT-3423).
      if (CONTACT_ASK.test(text)) askedBeforeMessage = true;
    }

    // A message that would end the call: the application may ask one thing first, once (PANT-3423).
    const parting =
      action?.type === 'take_message' && decision.action?.type === 'take_message'
        ? action.message
        : brain !== undefined && action?.type === 'end' && action.reason === 'completed'
          ? {}
          : undefined;
    if (parting !== undefined && !leaving && !askedBeforeMessage && cfg.askBeforeMessage) {
      askedBeforeMessage = true;
      let ask: string | undefined;
      try {
        ask = cfg.askBeforeMessage(state(), parting, party);
      } catch {
        ask = undefined;
      }
      if (ask !== undefined) {
        cfg.onSignal?.('ask_again');
        // An answer in the same reply stays; only the parting makes way for the question (PANT-3537).
        const answer = brain !== undefined && ownWords ? beforeParting(text) : '';
        text = answer === '' ? ask : withinLength(`${answer} ${ask}`, limits.maxOutputCharsPerTurn);
        if (action?.type === 'take_message') waiting = action;
        action = null;
      }
    }

    // A fixed line or a hook's line in place of the model's: the model's thought did not reach the caller.
    if (text !== decision.say) ownWords = false;

    if (action === null && nothingLeft && ownWords && lines.ungrounded !== undefined) {
      text = lines.ungrounded;
      ownWords = false;
    }

    // Never two holding lines running, and never the same one twice (PANT-3537).
    if (action === null && holding && ownWords) {
      text = holding.shape(text) || (lines.keepTalking ?? 'What else should I know about it?');
    }

    if (action === null && cfg.shapeReply) {
      try {
        text = cfg.shapeReply(text, state(), party);
      } catch {
        // The reply stays as it was.
      }
    }

    // A reply with no words is never sent (PANT-2780): the caller would hear nothing. A fixed line goes instead.
    if (text.trim() === '') {
      text = (action && lines.emptyClose?.[action.type]) ?? lines.emptyReply ?? lines.apology;
      ownWords = false;
    }
    // Keep the one-ask bound, including actions that have already taken effect.
    if (action && ASKS.test(text)) {
      // Preserve complete statements before the first ask, including a transfer announcement.
      const ask = text.search(ASKS);
      const cut = [...text.slice(0, ask).matchAll(/[.!](?=\s)/gu)].at(-1)?.index;
      const closing = cut === undefined ? '' : text.slice(0, cut + 1);
      if (action.type === 'forward') {
        // A caller about to be put through is never told goodbye (PANT-3738).
        text = closing || (lines.emptyClose?.forward ?? 'One moment, please.');
      } else {
        const goodbye = closing ? `${closing} Goodbye.` : 'Thank you for calling. Goodbye.';
        text = goodbye.length <= limits.maxOutputCharsPerTurn ? goodbye : 'Goodbye.';
      }
      ownWords = false;
    }
    // A question of theirs is never left open at the end without a word about it.
    if (action && action.type !== 'forward' && brain?.owes(decision.thought) && !SAYS_OPEN.test(text)) {
      text = `${lines.stillOpen ?? 'I still owe you an answer on one thing, so somebody will come back to you on it.'} ${text}`;
    }
    let spoken: TurnDecision = decision;

    // 5. Count the reply (repeats, output characters) and show it to the monitor.
    const replyBreach = counter.note({ type: 'reply', text });
    counters.repeatedReplies = counter.totals().repeats;
    if (replyBreach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', replyBreach);
    let event = replyEvent(text);
    const seen = merge(observe({ type: 'reply', sessionId, event }));
    if (seen) {
      const closes = closing(seen);
      if (closes) return yield* close(closes.line, closes.action, 'guard', seen);
      if (seen.reason !== 'loop_detected' || !allowedSpeech) return yield* say(lines.refusal);

      // Retry speech only. Never replay a selection callback or commit another decision.
      const redirect = lines.replyRedirect ?? lines.refusal;
      const remaining = limits.maxTokensPerTurn - turnTokens;
      if (decision.action || remaining <= 0) return yield* say(redirect);
      let rewrite: TurnDecision;
      try {
        const result = await ask([...context, systemNotice(REPHRASE_NOTICE)], remaining);
        if (result === ABORTED || signal.aborted) return;
        const breach = charge(result);
        if (breach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', breach);
        rewrite = decisionSchema.parse(withoutBlankFacts(result.value));
        rewrite = { ...rewrite, say: grounded(withinLength(rewrite.say, limits.maxOutputCharsPerTurn)) };
      } catch {
        if (signal.aborted) return;
        counters.modelFailures += 1;
        return yield* say(redirect);
      }
      const key = normaliseText(rewrite.say);
      if (
        rewrite.action ||
        !key ||
        key === normaliseText(text) ||
        history.some((line) => line.role === 'assistant' && normaliseText(line.text) === key)
      ) {
        return yield* say(redirect);
      }
      const unsaid = { text, event };
      text = rewrite.say;
      spoken = rewrite;
      event = replyEvent(text);
      try {
        const checked = cfg.guard(event, guardContext);
        if (!('verdict' in checked)) return yield* say(redirect);
        const stop = closing(checked);
        if (stop) return yield* close(stop.line, stop.action, 'guard', checked);
        if (checked.verdict !== 'allow') return yield* say(redirect);
      } catch {
        return yield* close(lines.refusal, TAKE_MESSAGE, 'guard', { verdict: 'end', reason: 'policy_violation' });
      }
      const breach = counter.note({ type: 'reply', text });
      counters.repeatedReplies = counter.totals().repeats;
      if (breach) return yield* close(lines.limit, TAKE_MESSAGE, 'limit', breach);
      const checked = merge(observe({ type: 'reply', sessionId, event }));
      if (checked) {
        const stop = closing(checked);
        if (stop) return yield* close(stop.line, stop.action, 'guard', checked);
        return yield* say(redirect);
      }
      // The other party hears the new words, never the repeat, so the repeat is not counted against the
      // conversation: the same honest answer to several questions is no loop (PANT-3273).
      counter.note({ type: 'reply_replaced', text: unsaid.text });
      counters.repeatedReplies = counter.totals().repeats;
      const failed = observe({ type: 'reply_replaced', sessionId, event: unsaid.event });
      const stop = failed && closing(failed);
      if (stop) return yield* close(stop.line, stop.action, 'guard', failed);
    }

    // A goodbye is only heard, never known: the end waits for the quiet after it (`tick`).
    if (mayLeave && (action?.type === 'end' || action?.type === 'take_message')) {
      if (action.type === 'take_message') waiting = action;
      leavesWith = action;
      action = null;
    }

    // 6. One reply; when an action ends the session, the end event names it.
    counters.outputChars += text.length;
    history.push({ role: 'party', text: party }, { role: 'assistant', text });
    // The brain moves only now, after everything that could stop the reply: a thought starts once the
    // holding line is certain to be heard, and never delays it.
    holding?.said(text);
    if (brain) {
      const now = {
        turn,
        party,
        seen: offeredParts,
        history: Object.freeze(history.map((line) => Object.freeze({ ...line }))),
      };
      if (ownWords) brain.apply(spoken.thought, { ...now, reply: text, offered: thinking?.offered });
      // Notes are the code's to start, so a reply that was replaced does not lose them.
      if (!action && !leavesWith) brain.prepare(now);
    }
    if (action) finish(action, 'decision');
    yield event;
    if (action) yield { type: 'end', sessionId, reason: `action:${action.type}` };
  }

  const checkTurn = (turn: Turn): void => {
    if (turn.sessionId !== sessionId) throw new Error('the turn belongs to another session');
    if (turn.modality === 'audio' || turn.parts.some((part) => part.type === 'audio')) {
      throw new TypeError('the turn loop takes text and DTMF only; the voice runtime transcribes audio first');
    }
  };

  async function* handle(turn: Turn, turnSignal: AbortSignal): AsyncGenerator<ReplyEvent> {
    checkTurn(turn);
    if (current) return;
    const signal = AbortSignal.any([session.signal, turnSignal]);
    if (signal.aborted) return;
    activeTurns += 1;
    try {
      yield* runTurn(turn, signal);
    } finally {
      activeTurns -= 1;
      lastActivity = cfg.clock.now();
      // Aborted only after the end event left, so a session-signal wrapper does not swallow it.
      if (current) session.abort();
    }
  }

  const tick = (): GuardVerdict | undefined => {
    if (current) return undefined;
    const now = cfg.clock.now();
    // Silence is not counted while a turn is being answered, nor while a person holds the conversation.
    const idle = activeTurns === 0 && !held;
    if (leavesWith && idle && quiet.counted(now - lastActivity) >= GOODBYE_WAIT_MS) {
      // Our goodbye was said: nothing is said again.
      finish(leavingWith('goodbye', leavesWith) ?? leavesWith, 'decision', undefined, '');
      session.abort();
      return undefined;
    }
    const silentMs = quiet.counted(now - lastActivity);
    const breach =
      counter.note({ type: 'elapsed', ms: now - startedAt }) ??
      (idle ? counter.note({ type: 'silence', ms: silentMs }) : undefined);
    if (breach) {
      const line = (breach.reason === 'limit_silence' ? cfg.quiet?.goodbye(state()) : undefined) ?? lines.limit;
      finish(TAKE_MESSAGE, 'limit', breach, line);
      history.push({ role: 'assistant', text: line });
      session.abort();
      return breach;
    }
    const seen = idle ? observe({ type: 'silence', sessionId, silentMs }) : undefined;
    const closes = seen && closing(seen);
    if (!seen || !closes) return undefined;
    finish(closes.action, 'guard', seen, closes.line);
    history.push({ role: 'assistant', text: closes.line });
    session.abort();
    return seen;
  };

  const quietLine = (): string | undefined => {
    if (current || held || activeTurns > 0 || leavesWith || !cfg.quiet) return undefined;
    if (!quiet.due(cfg.clock.now() - lastActivity)) return undefined;
    const line = cfg.quiet.line(state());
    quiet.said();
    lastActivity = cfg.clock.now();
    history.push({ role: 'assistant', text: line });
    return line;
  };

  const noteInterrupted = (heardText: string): void => {
    lastActivity = cfg.clock.now();
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i]?.role !== 'assistant') continue;
      if (heardText.trim().length === 0) history.splice(i, 1);
      else history[i] = { role: 'assistant', text: heardText };
      return;
    }
  };

  const noteActivity = (): void => {
    lastActivity = cfg.clock.now();
  };

  const hold = (next: boolean): void => {
    held = next;
    leavesWith = undefined;
    lastActivity = cfg.clock.now();
  };

  const noteExchange = (line: ExchangedLine): GuardVerdict | undefined => {
    if ('party' in line) checkTurn(line.party);
    if (current) return undefined;
    lastActivity = cfg.clock.now();
    leavesWith = undefined;
    if ('said' in line) {
      if (line.said.length > 0) history.push({ role: 'assistant', text: line.said });
      return undefined;
    }
    const { limitBreach, monitorVerdict } = line.counted ? {} : countTurn(line.party);
    const party = partyLine(line.party);
    if (party.length > 0) history.push({ role: 'party', text: party });
    const verdict = limitBreach ?? monitorVerdict;
    const closes = limitBreach
      ? { line: lines.limit, action: TAKE_MESSAGE }
      : monitorVerdict && closing(monitorVerdict);
    // A `refuse` asks for the scripted redirect in place of a reply; here nobody is replying.
    if (!verdict || !closes) return undefined;
    finish(closes.action, limitBreach ? 'limit' : 'guard', verdict, closes.line);
    history.push({ role: 'assistant', text: closes.line });
    session.abort();
    return verdict;
  };

  /** Charges a dropped early call; a breach it causes is reported by the next turn's own count. */
  const chargeDropped = (usage: { inputTokens: number; outputTokens: number }): void => {
    counters.inputTokens += usage.inputTokens;
    counters.outputTokens += usage.outputTokens;
    const units = costUnits(usage);
    counters.costUnits += units;
    counter.note({ type: 'cost', units });
  };

  const anticipate = (turn: Turn): void => {
    const llm = cfg.llm;
    if (cfg.early !== true || !startsEarly(llm)) return;
    if (current || held || activeTurns > 0) return;
    // A turn the limits will close is never answered by the model: no call is started for it.
    const totals = counter.totals();
    if (totals.turns + 1 > limits.maxTurns || totals.costUnits > limits.maxCostUnits) return;
    if (turn.modality !== 'text' || !turn.parts.every((part) => part.type === 'text')) return;
    const party = partyLine(turn);
    if (party.length === 0) return;
    const before = turns;
    // The state the turn will see once counted: one more turn, nothing else changed.
    const now = Object.freeze({ ...state(), turns: turns + 1 });
    const signal = session.signal;
    void gather(turn, party, now, signal, EARLY)
      .then((gathered) => {
        // A turn that started or was counted meanwhile asks for itself; this one is not started.
        if (gathered === undefined || current || held || activeTurns > 0 || turns !== before) return;
        llm.early(request(gathered.context, limits.maxTokensPerTurn, signal), { onDropped: chargeDropped });
      })
      .catch(() => undefined);
  };

  const aside = async (turn: Turn, notice: string, signal: AbortSignal): Promise<string | undefined> => {
    checkTurn(turn);
    const free = () => !current && !held && activeTurns === 0 && leavesWith === undefined;
    if (!free() || counter.totals().costUnits >= limits.maxCostUnits) return undefined;
    const stop = AbortSignal.any([signal, session.signal]);
    try {
      const party = partyLine(turn);
      const gathered = await gather(turn, party, state(), stop, EARLY);
      if (gathered === undefined) return undefined;
      const parts = [...gathered.context, systemNotice(notice)];
      const result = await abortable(cfg.llm.generate(request(parts, limits.maxTokensPerTurn, stop)), stop);
      if (result === ABORTED) return undefined;
      // A breach it causes is reported by the next turn's own count.
      chargeDropped(result.usage);
      const parsed = decisionSchema.safeParse(withoutBlankFacts(result.value));
      if (!parsed.success || parsed.data.action !== null) return undefined;
      const said = withinLength(parsed.data.say, limits.maxOutputCharsPerTurn);
      const text = (cfg.groundReply?.(said, party) ?? said).trim();
      const key = normaliseText(text);
      if (!key || history.some((line) => line.role === 'assistant' && normaliseText(line.text) === key))
        return undefined;
      const guarded = cfg.guard(replyEvent(text), guardContext);
      return 'verdict' in guarded && guarded.verdict === 'allow' && free() && !stop.aborted ? text : undefined;
    } catch {
      return undefined;
    }
  };

  const end = (cause: ConversationOutcome['cause']): ConversationOutcome => {
    const outcome = finish(
      cause === 'caller_ended'
        ? (leavingWith('hung_up', leavesWith ?? waiting) ?? { type: 'end', reason: 'caller_request' })
        : TAKE_MESSAGE,
      cause,
    );
    session.abort();
    return outcome;
  };

  return Object.freeze({
    sessionId,
    handler: (turn: Turn, signal: AbortSignal) => handle(turn, signal),
    signal: session.signal,
    tick,
    quietLine,
    noteInterrupted,
    noteActivity,
    noteExchange,
    aside,
    hold,
    anticipate,
    outcome: () => current,
    state,
    end,
    thoughts: () => brain?.list() ?? Object.freeze([]),
    settled: () => brain?.settled() ?? Promise.resolve(Object.freeze([])),
  });
}
