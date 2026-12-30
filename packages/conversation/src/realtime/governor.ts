// The realtime governor (PANT-2920, D38 around a speech-to-speech model, proposed D82). A model
// such as Gemini Live hears the caller and speaks its own reply, so the turn loop's order (the
// model writes, the guard reads the whole reply, then it is spoken) is gone. The governor keeps
// D38's code layers around such a model, and calls no model itself:
// - the output guard reads the model's transcript as it streams (`StreamingMatcher`) and refuses
//   on the piece that completes a leak; `guardedChars` tells a speech gate how far it may release;
// - the deterministic monitor sees each heard turn, each finished reply, silence, DTMF and every
//   call outside the closed function set, with the same ladder as in the turn loop;
// - the limit counter counts turns, time, repeats, DTMF and cost, the cost through the runtime's
//   own mapping for audio tokens (L11);
// - the model acts only through the closed function set (`functions.ts`), checked as the turn loop
//   checks a decision: the strict schemas, `allowedTargets`, the `ActionGate`, the fact checks;
// - lines that must be said word for word are scripted lines, handed to the runtime to speak;
// - the application's own check of the streamed reply (`checkReply`) may hold part of it back or cut
//   it, and its progress notice (`notice()`) is the runtime's to put in the model's context (PANT-3009).
// Caller text never comes back out: a function result carries a fixed code, the application's own
// fixed lines and public knowledge entries; a verdict record and a log entry carry codes and
// counters. The caller's words reach `look_up`'s search as a party part and nowhere else.

import type { HistoryMessage } from '../llm.js';
import { ActionSchema, DECISION_CAPS, type DecisionAction } from '../loop/actions.js';
import { CONTEXT_HOOK_MAX_CHARS } from '../loop/conversation.js';
import { GOODBYE_WAIT_MS, mayBeLeaving, onlyGoodbye, saidGoodbye } from '../loop/goodbye.js';
import { createLimitCounter } from '../loop/limit-counter.js';
import { asksForAMoment, createQuietWatch } from '../loop/quiet.js';
import {
  type ConversationCounters,
  type ConversationOutcome,
  type ConversationState,
  type GateHold,
  isHold,
} from '../loop/types.js';
import { memoryPart } from '../parts.js';
import { createOutputMatcher, type GuardFinding, type StreamingMatcher } from '../safety/guard.js';
import { type GuardVerdict, type MonitorEvent, validateLimits } from '../safety-types.js';
import type { ContactRef, ContentPart, Turn } from '../turn.js';
import { isRealtimeFunction, REALTIME_ARGUMENTS, REALTIME_FUNCTIONS, type RealtimeFunctionName } from './functions.js';
import type {
  RealtimeCostMapping,
  RealtimeFunctionCall,
  RealtimeFunctionResult,
  RealtimeGovernor,
  RealtimeGovernorConfig,
  RealtimeInput,
  RealtimeResultCode,
  RealtimeUsage,
  RealtimeVerdict,
} from './types.js';

/** The most of the caller's latest words `look_up` searches with (L10). */
export const LOOK_UP_QUERY_MAX_CHARS = 300;

/** The most function calls the model may make in one caller turn before each is refused (`over_budget`). */
export const REALTIME_CALLS_PER_TURN = 4;

/** The most characters of a function call's arguments the governor reads. */
const ARGUMENTS_MAX_CHARS = 4000;

const TAKE_MESSAGE: DecisionAction = Object.freeze({ type: 'take_message', message: Object.freeze({}) });
const END_NO_FIT: DecisionAction = Object.freeze({ type: 'end', reason: 'no_fit' });
const ALLOW: RealtimeVerdict = Object.freeze({ verdict: 'allow' });
const DROP: RealtimeVerdict = Object.freeze({ verdict: 'drop' });
const MONITOR_FAILED: GuardVerdict = Object.freeze({ verdict: 'handoff', reason: 'policy_violation' });
const NO_ENTRIES: readonly ContentPart[] = Object.freeze([]);

/** Cost units for one usage report under a runtime's mapping; `NaN` when a count is not a finite, non-negative number. */
export function realtimeCostUnits(usage: RealtimeUsage, mapping: RealtimeCostMapping): number {
  const count = (value: number | undefined): number =>
    value === undefined ? 0 : typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : Number.NaN;
  return (
    count(usage.inputTextTokens) * mapping.inputText +
    count(usage.inputAudioTokens) * mapping.inputAudio +
    count(usage.outputTextTokens) * mapping.outputText +
    count(usage.outputAudioTokens) * mapping.outputAudio
  );
}

function validateMapping(mapping: RealtimeCostMapping): Readonly<RealtimeCostMapping> {
  const keys = ['inputText', 'inputAudio', 'outputText', 'outputAudio'] as const;
  for (const key of keys) {
    const value = (mapping as unknown as Record<string, unknown>)?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`cost mapping ${key} must be a finite, non-negative number`);
    }
  }
  return Object.freeze({ ...mapping });
}

/** The arguments of a call as an object: parsed from JSON text, capped, or `undefined` when unreadable. */
function argumentsOf(given: unknown): unknown {
  if (given === undefined || given === null || given === '') return {};
  if (typeof given !== 'string') return given;
  if (given.length > ARGUMENTS_MAX_CHARS) return undefined;
  try {
    return JSON.parse(given) as unknown;
  } catch {
    return undefined;
  }
}

/** The history line for a heard turn: its text, with DTMF digits marked as keypad input, as in the turn loop. */
function partyLine(turn: Turn): string {
  return turn.parts
    .map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? `[keypad ${part.digits}]` : ''))
    .filter((text) => text.length > 0)
    .join(' ');
}

/** One response being streamed: its guard, its text so far, and whether it was cut. */
interface Response {
  readonly stream: StreamingMatcher;
  text: string;
  /** `cut`: the application held the rest back; the runtime reports what was heard with `interrupted`. */
  state: 'open' | 'refused' | 'cut' | 'dropped' | 'done';
}

const CUT: RealtimeVerdict = Object.freeze({ verdict: 'cut' });
/** A cut, with what to say if the caller heard nothing of the reply; never once the conversation is over. */
const cutWith = (instead: string, over: boolean): RealtimeVerdict =>
  over || instead.trim() === '' ? CUT : Object.freeze({ verdict: 'cut', instead });

/** Told to the model when it ends the call on a goodbye, or while they asked for a moment. */
const LINE_STAYS_OPEN =
  'The line stays open for a few seconds, in case they go on. If you said goodbye already, or they asked you to wait, say nothing more; otherwise say one short goodbye. If they say something else, go on as usual.';

/**
 * Creates the governor for one conversation with one contact. Throws `RangeError` on invalid limits,
 * an invalid cost mapping or an invalid guard length.
 */
export function createRealtimeGovernor(
  cfg: RealtimeGovernorConfig,
  init: { sessionId: string; contact: ContactRef },
): RealtimeGovernor {
  const { sessionId, contact } = init;
  const limits = validateLimits(cfg.limits);
  const mapping = validateMapping(cfg.costMapping);
  const counter = createLimitCounter(limits);
  const lines = Object.freeze({ ...cfg.scriptedLines });
  const allowed = new Set(cfg.allowedTargets.map((target) => target.id));
  // Live can skip look_up entirely. Only grant exceptions for entries returned on this turn.
  let publicTexts: readonly string[] = [];
  const matcher = createOutputMatcher({
    ...cfg.guard,
    sayable: () => publicTexts,
    partySaid: () => history.filter((line) => line.role === 'party').map((line) => line.text),
    lines: { refusal: lines.refusal },
  });
  const session = new AbortController();

  const startedAt = cfg.clock.now();
  let lastActivity = startedAt;
  /** A person answers in place of the model (`hold`). */
  let held = false;
  let turns = 0;
  let guardRefusals = 0;
  let latestWords = '';
  /** The party said goodbye last: nothing is asked of them any more (PANT-4295). */
  let leaving = false;
  /** Where in the history the first of their goodbyes stands. */
  let leftAt = 0;
  /** They asked for a moment beside a goodbye, which is most likely for somebody else: nothing is said to them. */
  let moment = false;
  /** It may be a goodbye: an end the model chooses waits for the quiet too. */
  let mayLeave = false;
  /** What the conversation ends with once it is quiet after a goodbye; anything else they say takes it back. */
  let leavesWith: DecisionAction | undefined;
  /** A message the model took that still waited for one more answer. */
  let waiting: DecisionAction | null = null;
  let callsThisTurn = 0;
  const callsSeen = new Set<string>();
  let current: ConversationOutcome | undefined;
  const responses = new Map<string, Response>();
  const quiet = createQuietWatch(cfg.quiet, limits.maxSilenceMs);
  const history: HistoryMessage[] = [];
  const facts: Record<string, string> = {};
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
    session.abort();
    return current;
  };

  /** What a party who is leaving leaves behind, as in the turn loop. */
  const leavingWith = (how: 'goodbye' | 'hung_up', proposed: DecisionAction | null): DecisionAction | undefined => {
    try {
      const action = cfg.onLeaving?.(state(), how, proposed);
      return action === undefined || !ActionSchema.safeParse(action).success ? undefined : action;
    } catch {
      return undefined;
    }
  };

  /** Ends the conversation with a scripted line, which the runtime speaks and history keeps. */
  const close = (
    line: string,
    action: DecisionAction,
    cause: ConversationOutcome['cause'],
    verdict: GuardVerdict,
  ): RealtimeVerdict => {
    if (current) return DROP;
    finish(action, cause, verdict, line);
    history.push({ role: 'assistant', text: line });
    return Object.freeze({ verdict: verdict.verdict === 'end' ? 'end' : 'handoff', reason: verdict.reason, line });
  };

  /** A monitor verdict: `end` and `handoff` (and `restart`, which this slice cannot do) close with a message. */
  const closesWith = (verdict: GuardVerdict): { line: string; action: DecisionAction } | undefined => {
    switch (verdict.verdict) {
      case 'end':
        return { line: lines.limit, action: END_NO_FIT };
      case 'handoff':
      case 'restart':
        return { line: lines.handoff, action: TAKE_MESSAGE };
      default:
        return undefined;
    }
  };

  const merge = (...verdicts: (GuardVerdict | undefined)[]): GuardVerdict | undefined =>
    verdicts.find((v) => v !== undefined && closesWith(v) !== undefined) ??
    verdicts.find((v) => v !== undefined && v.verdict !== 'allow');

  const observeMonitor = (event: MonitorEvent): GuardVerdict | undefined => {
    try {
      return cfg.monitor.observe(event);
    } catch {
      return MONITOR_FAILED; // A throwing monitor fails closed.
    }
  };

  /** A limit breach ends with the limit line and a message, as in the turn loop. */
  const limitClose = (breach: GuardVerdict): RealtimeVerdict => close(lines.limit, TAKE_MESSAGE, 'limit', breach);

  /** What a monitor verdict means here: a close, a refusal with `line`, or nothing. */
  const monitorAnswer = (seen: GuardVerdict | undefined, refusalLine: string): RealtimeVerdict | undefined => {
    if (!seen) return undefined;
    const closes = closesWith(seen);
    if (closes) {
      return close(closes.line, closes.action, 'guard', {
        verdict: seen.verdict === 'end' ? 'end' : 'handoff',
        reason: seen.reason,
      });
    }
    if (seen.verdict === 'allow') return undefined;
    cfg.onSignal?.('refused');
    history.push({ role: 'assistant', text: refusalLine });
    return Object.freeze({ verdict: 'refuse', reason: seen.reason, line: refusalLine });
  };

  const checkTurn = (turn: Turn): void => {
    if (turn.sessionId !== sessionId) throw new Error('the turn belongs to another session');
    if (turn.modality === 'audio' || turn.parts.some((part) => part.type !== 'text' && part.type !== 'dtmf')) {
      throw new TypeError('the governor takes the heard transcript as text and DTMF only');
    }
    if (turn.parts.some((part) => part.origin !== 'party')) throw new TypeError('a heard turn holds party parts only');
  };

  const heard = (turn: Turn): RealtimeVerdict => {
    checkTurn(turn);
    if (current) return DROP;
    const now = cfg.clock.now();
    lastActivity = now;
    turns += 1;
    publicTexts = [];
    callsThisTurn = 0;
    callsSeen.clear();
    const said = turn.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(' ')
      .trim();
    if (said.length > 0) latestWords = said.slice(0, LOOK_UP_QUERY_MAX_CHARS);
    const line = partyLine(turn);
    const read = held || line.length === 0 ? {} : (cfg.heardFacts?.(line, state()) ?? {});
    if (line.length > 0) history.push({ role: 'party', text: line });
    quiet.heard(line);
    moment = cfg.onLeaving !== undefined && !held && mayBeLeaving(line) && asksForAMoment(line);
    // A thanks after a goodbye, on a line of its own, takes nothing back.
    const already = leaving;
    leaving =
      cfg.onLeaving !== undefined &&
      !held &&
      !moment &&
      saidGoodbye(history.filter((one) => one.role === 'party').map((one) => one.text));
    if (leaving && !already) leftAt = history.length;
    mayLeave = leavesWith !== undefined || (cfg.onLeaving !== undefined && !held && mayBeLeaving(line));
    if (!leaving) leavesWith = undefined;
    for (const [key, value] of Object.entries(read)) {
      const said = history.filter((one) => one.role === 'party').map((one) => one.text);
      if (key in facts || (cfg.acceptFact && !cfg.acceptFact(key, value, said))) continue;
      if (Object.keys(facts).length < DECISION_CAPS.factCount) facts[key] = value;
    }

    // A line a person answers is not the model's turn: only the duration and the DTMF digits count.
    const limitVerdicts: (GuardVerdict | undefined)[] = [
      held ? undefined : counter.note({ type: 'turn' }),
      counter.note({ type: 'elapsed', ms: now - startedAt }),
    ];
    const monitorVerdicts: (GuardVerdict | undefined)[] = held
      ? []
      : [observeMonitor({ type: 'turn', sessionId, turn })];
    for (const part of turn.parts) {
      if (part.type !== 'dtmf') continue;
      monitorVerdicts.push(observeMonitor({ type: 'dtmf', sessionId, digits: part.digits }));
      for (const _digit of part.digits) {
        counters.dtmf += 1;
        limitVerdicts.push(counter.note({ type: 'dtmf', atMs: now }));
      }
    }
    const breach = merge(...limitVerdicts);
    if (breach) return limitClose(breach);
    return monitorAnswer(merge(...monitorVerdicts), lines.refusal) ?? ALLOW;
  };

  /** Refuses a response on a guard finding: recorded with counters and no text, then cut. */
  const refuseResponse = (response: Response, finding: GuardFinding): RealtimeVerdict => {
    response.state = 'refused';
    guardRefusals += 1;
    cfg.guard.sink?.record({
      sessionId,
      source: 'guard',
      verdict: 'refuse',
      reason: finding.reason,
      check: finding.check,
      counters: Object.freeze({ outputChars: response.text.length, refusals: guardRefusals }),
    });
    cfg.onSignal?.('refused');
    history.push({ role: 'assistant', text: lines.refusal });
    return Object.freeze({ verdict: 'refuse', reason: finding.reason, line: lines.refusal });
  };

  const responseOf = (responseId: string): Response => {
    let response = responses.get(responseId);
    if (!response) {
      response = { stream: matcher.stream(), text: '', state: 'open' };
      responses.set(responseId, response);
    }
    return response;
  };

  /** Closed by a guard, the monitor or a limit: nothing more of the model is released. */
  const cut = (): boolean => current !== undefined && current.cause !== 'decision';

  /** Tells the application a line was heard; its counts never change a call. */
  const noteSaid = (text: string): void => {
    if (!cfg.noteSaid || text.trim().length === 0) return;
    try {
      cfg.noteSaid(text);
    } catch {
      // A count that fails changes nothing.
    }
  };

  /** The application's check of the text so far: how far it may be released, or `cut`. Throwing holds nothing back. */
  const checked = (text: string, done = false): number | 'cut' | { instead: string } => {
    if (!cfg.checkReply) return text.length;
    try {
      const answer = cfg.checkReply(text, state(), done);
      if (answer === 'cut' || typeof answer === 'object') return answer;
      return typeof answer === 'number' && Number.isFinite(answer)
        ? Math.max(0, Math.min(text.length, answer))
        : text.length;
    } catch {
      return text.length;
    }
  };

  const replyDelta = (responseId: string, delta: string): RealtimeVerdict => {
    if (typeof delta !== 'string') throw new TypeError('a reply piece must be text');
    const response = responseOf(responseId);
    if (response.state !== 'open' || cut()) return DROP;
    lastActivity = cfg.clock.now();
    if (moment) {
      response.state = 'cut';
      return CUT;
    }
    response.text += delta;
    let finding: GuardFinding | undefined;
    try {
      finding = response.stream.push(delta);
    } catch {
      finding = { check: 'unreadable_output', reason: 'policy_violation' }; // A guard that throws fails closed.
    }
    if (finding) return refuseResponse(response, finding);
    const releasable = checked(response.text);
    if (typeof releasable !== 'number') {
      response.state = 'cut';
      return releasable === 'cut' ? CUT : cutWith(releasable.instead, current !== undefined);
    }
    return Object.freeze({ verdict: 'allow', guardedChars: Math.min(response.stream.checkedChars, releasable) });
  };

  const replyDone = (responseId: string): RealtimeVerdict => {
    const response = responseOf(responseId);
    if (response.state !== 'open' || cut()) return DROP;
    let finding: GuardFinding | undefined;
    try {
      finding = response.stream.finish();
    } catch {
      finding = { check: 'unreadable_output', reason: 'policy_violation' };
    }
    if (finding) return refuseResponse(response, finding);
    const whole = current ? response.text.length : checked(response.text, true);
    if (typeof whole !== 'number') {
      response.state = 'cut';
      return whole === 'cut' ? CUT : cutWith(whole.instead, false);
    }
    response.state = 'done';
    const text = response.text;
    if (text.trim().length === 0) return ALLOW;
    noteSaid(text);
    lastActivity = cfg.clock.now();
    history.push({ role: 'assistant', text });
    counters.outputChars += text.length;
    // A conversation closed by a decision lets the model finish its words, guarded; nothing is counted then.
    if (current) return Object.freeze({ verdict: 'allow', guardedChars: text.length });
    const breach = counter.note({ type: 'reply', text });
    counters.repeatedReplies = counter.totals().repeats;
    if (breach) return limitClose(breach);
    const seen = observeMonitor({
      type: 'reply',
      sessionId,
      event: { type: 'reply', reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] } },
    });
    const answer = monitorAnswer(
      seen,
      seen?.reason === 'loop_detected' ? (lines.replyRedirect ?? lines.refusal) : lines.refusal,
    );
    return answer ?? Object.freeze({ verdict: 'allow', guardedChars: text.length });
  };

  const interrupted = (responseId: string, heardText: string): RealtimeVerdict => {
    const response = responseOf(responseId);
    const wasOpen = response.state === 'open' || response.state === 'cut';
    response.state = 'dropped';
    lastActivity = cfg.clock.now();
    // Only what the caller heard is kept, and only of a response that was neither refused nor finished.
    if (wasOpen && typeof heardText === 'string' && heardText.trim().length > 0) {
      const heard = heardText.slice(0, response.text.length || heardText.length);
      history.push({ role: 'assistant', text: heard });
      noteSaid(heard);
    }
    return DROP;
  };

  const usage = (reported: RealtimeUsage): RealtimeVerdict => {
    if (current) return DROP;
    const units = realtimeCostUnits(reported ?? {}, mapping);
    if (!Number.isFinite(units)) return limitClose({ verdict: 'end', reason: 'limit_cost' }); // An unreadable count fails closed.
    counters.inputTokens += (reported.inputTextTokens ?? 0) + (reported.inputAudioTokens ?? 0);
    counters.outputTokens += (reported.outputTextTokens ?? 0) + (reported.outputAudioTokens ?? 0);
    counters.costUnits += units;
    const breach = counter.note({ type: 'cost', units });
    return breach ? limitClose(breach) : ALLOW;
  };

  const observe = (input: RealtimeInput): RealtimeVerdict => {
    switch (input.type) {
      case 'heard':
        return heard(input.turn);
      case 'reply_delta':
        return replyDelta(input.responseId, input.text);
      case 'reply_done':
        return replyDone(input.responseId);
      case 'interrupted':
        return interrupted(input.responseId, input.heardText);
      case 'said':
        if (current) return DROP;
        lastActivity = cfg.clock.now();
        if (typeof input.line === 'string' && input.line.length > 0)
          history.push({ role: 'assistant', text: input.line });
        return ALLOW;
      case 'usage':
        return usage(input.usage);
      case 'activity':
        lastActivity = cfg.clock.now();
        return current ? DROP : ALLOW;
      default:
        throw new TypeError('unknown realtime input');
    }
  };

  // ---- Function calls -------------------------------------------------------------------------

  const log = (name: RealtimeFunctionName | 'undeclared', result: RealtimeFunctionResult): RealtimeFunctionResult => {
    try {
      cfg.log?.(Object.freeze({ sessionId, name, code: result.code, atMs: cfg.clock.now() }));
    } catch {
      // A log that fails never changes a result.
    }
    return result;
  };

  const result = (code: RealtimeResultCode, extra: Omit<RealtimeFunctionResult, 'code'> = {}): RealtimeFunctionResult =>
    Object.freeze({ code, ...extra });

  /** A result that closes the conversation with a scripted line. */
  const closed = (code: RealtimeResultCode, verdict: RealtimeVerdict): RealtimeFunctionResult =>
    verdict.verdict === 'drop'
      ? result('closed')
      : result(code, { ended: true, verdict, ...('line' in verdict ? { line: verdict.line } : {}) });

  /** A decision the model made that closes the conversation: recorded as the outcome. */
  const decided = (action: DecisionAction | null, line?: string): RealtimeFunctionResult => {
    if (action === null) return result('not_allowed');
    finish(action, 'decision');
    if (line !== undefined) history.push({ role: 'assistant', text: line });
    return result('ok', { ended: true, ...(line !== undefined ? { line } : {}) });
  };

  /** The model ends the call. On what may be a goodbye that waits for the quiet after it (`tick`), as in the turn loop. */
  const ends = (action: DecisionAction | null): RealtimeFunctionResult => {
    if (action === null || !mayLeave) return decided(action);
    if (action.type === 'take_message') waiting = action;
    leavesWith = action;
    return result('ok', { note: LINE_STAYS_OPEN });
  };

  /** The gate, then the same check again; a gate that throws turns the action into a message. */
  const gated = (action: DecisionAction): DecisionAction | GateHold | null => {
    if (!cfg.gate) return action;
    let gatedAction: DecisionAction | GateHold | null;
    try {
      gatedAction = cfg.gate(action, state());
    } catch {
      return TAKE_MESSAGE;
    }
    if (gatedAction === null || isHold(gatedAction)) return gatedAction;
    if (!ActionSchema.safeParse(gatedAction).success) return TAKE_MESSAGE;
    if (gatedAction.type === 'forward' && !allowed.has(gatedAction.targetId)) return TAKE_MESSAGE;
    return gatedAction;
  };

  /** A forward or select the gate turned down: ask first when the application has a question, else say so. */
  let askedBeforeMessage = false;
  const turnedDown = (): RealtimeFunctionResult => {
    const ask = leaving ? undefined : cfg.askBeforeForward?.(state());
    if (ask !== undefined) {
      cfg.onSignal?.('ask_again');
      noteSaid(ask);
      return result('ask_first', { line: ask });
    }
    return result('not_allowed', lines.notForwarded === undefined ? {} : { line: lines.notForwarded });
  };

  /** Right, but too early (PANT-4292): the model is told what is missing and asks for it in its own words. */
  const tooEarly = (hold: GateHold): RealtimeFunctionResult => result('ask_first', { note: hold.notice });

  /** Runs one of the closed set. `args` is already an object, or `undefined` when it could not be read. */
  const run = async (name: RealtimeFunctionName, args: unknown): Promise<RealtimeFunctionResult> => {
    if (moment && (name === 'end' || name === 'take_message')) return result('not_allowed', { note: LINE_STAYS_OPEN });
    switch (name) {
      case 'forward': {
        const parsed = REALTIME_ARGUMENTS.forward.safeParse(args);
        // Anything but a configured id (a number, an unknown id, extra fields) is never dialled (D42).
        if (!parsed.success || !allowed.has(parsed.data.targetId)) {
          counters.forwardsDowngraded += 1;
          return result('not_allowed', lines.notForwarded === undefined ? {} : { line: lines.notForwarded });
        }
        const { targetId, urgent } = parsed.data;
        const action: DecisionAction = { type: 'forward', targetId, ...(urgent === undefined ? {} : { urgent }) };
        const passed = gated(action);
        if (passed === null) return result('not_allowed');
        if (isHold(passed)) return tooEarly(passed);
        if (passed.type !== 'forward') return turnedDown();
        return decided(passed);
      }
      case 'booking_reschedule':
      case 'select': {
        const parsed = REALTIME_ARGUMENTS[name].safeParse(args);
        if (!parsed.success) return result('invalid_arguments');
        const offered = new Set(cfg.allowedOptions?.(state()) ?? []);
        const asked = parsed.data.optionId;
        const optionId = offered.has(asked) ? asked : cfg.resolveOption?.(asked, '');
        if (optionId === undefined || !offered.has(optionId)) {
          const line = (name === 'select' ? cfg.onInvalidSelect?.() : undefined) ?? lines.invalidSelection;
          return result('not_offered', line === undefined ? {} : { line });
        }
        const handler = name === 'select' ? cfg.onSelect : cfg.onBookingReschedule;
        if (name === 'booking_reschedule' && !handler) return result('not_allowed');
        const passed = gated({ type: name, optionId });
        if (passed === null) return result('not_allowed');
        if (isHold(passed)) return tooEarly(passed);
        if (passed.type !== name) return turnedDown();
        if (!handler) return decided(passed);
        try {
          const selected = await handler(passed.optionId, state());
          if (current) return result('closed');
          if (selected.end === false) {
            history.push({ role: 'assistant', text: selected.say });
            return result('ok', { line: selected.say });
          }
          return decided(passed, selected.say);
        } catch {
          return decided(TAKE_MESSAGE, lines.handoff); // As in the turn loop: a failing hook becomes a message.
        }
      }
      case 'send_link': {
        if (!REALTIME_ARGUMENTS.send_link.safeParse(args).success) return result('invalid_arguments');
        if (!cfg.onSendLink) {
          return result('not_offered', lines.invalidSelection === undefined ? {} : { line: lines.invalidSelection });
        }
        const passed = gated({ type: 'send_link' });
        if (passed === null) return result('not_allowed');
        if (isHold(passed)) return tooEarly(passed);
        if (passed.type !== 'send_link') {
          return result('not_allowed', { line: lines.invalidSelection ?? lines.refusal });
        }
        try {
          const sent = await cfg.onSendLink(state());
          if (current) return result('closed');
          history.push({ role: 'assistant', text: sent.say });
          return result('ok', { line: sent.say });
        } catch {
          return decided(TAKE_MESSAGE, lines.handoff); // As in the turn loop: a failing hook becomes a message.
        }
      }
      case 'take_message': {
        const parsed = REALTIME_ARGUMENTS.take_message.safeParse(args);
        if (!parsed.success) return result('invalid_arguments');
        const message = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined));
        const passed = gated({ type: 'take_message', message });
        if (isHold(passed)) return tooEarly(passed);
        if (leaving && passed?.type === 'take_message') return ends(leavingWith('goodbye', passed) ?? passed);
        if (passed?.type === 'take_message' && !askedBeforeMessage && cfg.askBeforeMessage) {
          // As in the turn loop: the application may ask one thing before a message ends the call, once.
          askedBeforeMessage = true;
          let ask: string | undefined;
          try {
            ask = cfg.askBeforeMessage(state(), passed.message, latestWords);
          } catch {
            ask = undefined;
          }
          if (ask !== undefined) {
            cfg.onSignal?.('ask_again');
            noteSaid(ask);
            waiting = passed;
            return result('ask_first', { line: ask });
          }
        }
        return ends(passed);
      }
      case 'end': {
        const parsed = REALTIME_ARGUMENTS.end.safeParse(args);
        if (!parsed.success) return result('invalid_arguments');
        const passed = gated({ type: 'end', reason: parsed.data.reason });
        if (isHold(passed)) return tooEarly(passed);
        return ends(leaving && passed ? (leavingWith('goodbye', waiting ?? passed) ?? passed) : passed);
      }
      case 'note_answer': {
        const parsed = REALTIME_ARGUMENTS.note_answer.safeParse(args);
        if (!parsed.success) return result('invalid_arguments');
        const { questionId: key, value } = parsed.data;
        if (cfg.factKeys !== undefined && !cfg.factKeys.includes(key)) return result('not_allowed');
        const said = history.filter((line) => line.role === 'party').map((line) => line.text);
        if (cfg.acceptFact && !cfg.acceptFact(key, value, said)) return result('not_allowed');
        if (!(key in facts) && Object.keys(facts).length >= DECISION_CAPS.factCount) return result('not_allowed');
        facts[key] = value;
        return result('ok');
      }
      case 'look_up':
        if (!REALTIME_ARGUMENTS.look_up.safeParse(args).success) return result('invalid_arguments');
        return result('ok', { data: await lookUp() });
    }
  };

  /**
   * Searches with the caller's own latest words (L10): the model chooses when to look, never what.
   * Only text parts of origin `memory` come back, whole, up to `CONTEXT_HOOK_MAX_CHARS` together.
   */
  const lookUp = async (): Promise<readonly ContentPart[]> => {
    if (!cfg.context || latestWords.length === 0) return NO_ENTRIES;
    const turn: Turn = Object.freeze({
      sessionId,
      contact,
      modality: 'text',
      parts: Object.freeze([Object.freeze({ type: 'text', text: latestWords, origin: 'party' })]),
    });
    const lookupTurn = turns;
    let given: unknown;
    try {
      given = await cfg.context(turn);
    } catch {
      return NO_ENTRIES; // A search that fails finds nothing.
    }
    if (!Array.isArray(given)) return NO_ENTRIES;
    const kept: ContentPart[] = [];
    let left = CONTEXT_HOOK_MAX_CHARS;
    for (const part of given as (ContentPart | undefined)[]) {
      if (part?.type !== 'text' || typeof part.text !== 'string' || part.origin !== 'memory') continue;
      if (part.text.length > left) continue;
      left -= part.text.length;
      kept.push(memoryPart(part.text));
    }
    if (lookupTurn === turns && cfg.guard.sayable) {
      publicTexts = cfg.guard
        .sayable()
        .filter((text) => kept.some((part) => part.type === 'text' && part.text.includes(text)));
    }
    return Object.freeze(kept);
  };

  const call = async (fc: RealtimeFunctionCall): Promise<RealtimeFunctionResult> => {
    const name = fc?.name;
    if (!isRealtimeFunction(name)) {
      // Not a decision: a tool call, which the monitor and the limit counter count (L3). The name is the
      // model's text and is never passed on.
      if (current) return log('undeclared', result('closed'));
      const breach = counter.note({ type: 'tool_call', tool: 'undeclared' });
      const seen = observeMonitor({ type: 'tool_call', sessionId, tool: 'undeclared' });
      const verdict = merge(seen, breach);
      if (verdict && closesWith(verdict)) {
        // Closed with the line that offers to take a message, whichever check fired.
        const cause = seen && closesWith(seen) ? 'guard' : 'limit';
        return log(
          'undeclared',
          closed(
            'unknown_function',
            close(lines.handoff, TAKE_MESSAGE, cause, { verdict: 'end', reason: verdict.reason }),
          ),
        );
      }
      return log('undeclared', result('unknown_function'));
    }
    if (current) return log(name, result('closed'));
    lastActivity = cfg.clock.now();
    const args = argumentsOf(fc.arguments);
    const key = `${name}:${JSON.stringify(args ?? null)}`;
    callsThisTurn += 1;
    if (callsThisTurn > REALTIME_CALLS_PER_TURN || (name !== 'look_up' && callsSeen.has(key))) {
      return log(name, result('over_budget'));
    }
    callsSeen.add(key);
    if (args === undefined) return log(name, result('invalid_arguments'));
    return log(name, await run(name, args));
  };

  const tick = (): RealtimeVerdict | undefined => {
    if (current) return undefined;
    const now = cfg.clock.now();
    const silentMs = quiet.counted(now - lastActivity);
    if ((leaving || leavesWith) && !held && now - lastActivity >= GOODBYE_WAIT_MS) {
      const action = leavingWith('goodbye', leavesWith ?? waiting) ?? leavesWith;
      if (action) {
        // The model said its goodbye, so nothing is said again; when it said nothing, code does.
        const answered = history.slice(leftAt).some((one) => one.role === 'assistant');
        const line = answered ? '' : (lines.emptyClose?.[action.type] ?? onlyGoodbye(''));
        finish(action, 'decision', undefined, line);
        if (line !== '') history.push({ role: 'assistant', text: line });
        return Object.freeze({ verdict: 'end', reason: 'limit_silence', line });
      }
    }
    // Silence is not counted while a person holds the conversation.
    const breach =
      counter.note({ type: 'elapsed', ms: now - startedAt }) ??
      (held ? undefined : counter.note({ type: 'silence', ms: silentMs }));
    if (breach?.reason === 'limit_silence' && cfg.quiet) {
      return close(cfg.quiet.goodbye(state()), TAKE_MESSAGE, 'limit', breach);
    }
    if (breach) return limitClose(breach);
    const seen = held ? undefined : observeMonitor({ type: 'silence', sessionId, silentMs });
    const closes = seen && closesWith(seen);
    if (!seen || !closes) return undefined;
    return close(closes.line, closes.action, 'guard', seen);
  };

  const quietLine = (): string | undefined => {
    if (current || held || leaving || leavesWith || !cfg.quiet || !quiet.due(cfg.clock.now() - lastActivity))
      return undefined;
    const line = cfg.quiet.line(state());
    quiet.said();
    lastActivity = cfg.clock.now();
    history.push({ role: 'assistant', text: line });
    return line;
  };

  const hold = (next: boolean): void => {
    held = next;
    leaving = false;
    leavesWith = undefined;
    lastActivity = cfg.clock.now();
  };

  const end = (cause: ConversationOutcome['cause']): ConversationOutcome =>
    finish(
      cause === 'caller_ended'
        ? (leavingWith('hung_up', leavesWith ?? waiting) ?? { type: 'end', reason: 'caller_request' })
        : TAKE_MESSAGE,
      cause,
    );

  /** The application's notice: its own words about where the conversation stands, never the caller's. */
  const notice = (): string | undefined => {
    if (!cfg.progressNotice || current) return undefined;
    try {
      const text = cfg.progressNotice(state(), latestWords);
      return typeof text === 'string' && text.trim().length > 0 ? text : undefined;
    } catch {
      return undefined;
    }
  };

  return Object.freeze({
    sessionId,
    signal: session.signal,
    functions: REALTIME_FUNCTIONS,
    observe,
    call,
    tick,
    quietLine,
    hold,
    outcome: () => current,
    state,
    end,
    notice,
  });
}
