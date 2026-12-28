// Conversation-safety contract (D38, D42): the three layers' types. Fixed
// rules reach the model only as `TrustedRules`; limits are enforced in code
// by the engine's `LimitCounter`; every reply passes an `OutputGuard` before
// it reaches a Transport; a monitor may end, hand off or restart a session.
import type { TrustedRules } from './rules.js';
import type { ContactRef, ContentPart, ReplyEvent, Turn } from './turn.js';

/**
 * What a model is given for one step: the trusted rules, then context. Every
 * context part carries its origin, and none of them is a rule (B4.29).
 */
export interface ModelInput {
  rules: TrustedRules;
  context: readonly ContentPart[];
}

/**
 * Hard budgets enforced in code outside the model (B4.30). Every member is
 * required and finite; `validateLimits` rejects `Infinity`, `NaN` and
 * negative values. The engine's `LimitCounter` reads them; a `Transport`
 * never does.
 */
export interface ConversationLimits {
  maxTurns: number;
  maxDurationMs: number;
  maxRepeatedReplies: number;
  maxOutputCharsPerTurn: number;
  maxSilenceMs: number;
  maxTokensPerTurn: number;
  /** Tool access is off unless the operator raises it. */
  maxToolCalls: number;
  maxDtmfPerMinute: number;
  maxCostUnits: number;
}

/** Why a guard or monitor acted. A closed list: one code per limit and per catalogue category. */
export type GuardReasonCode =
  | 'limit_turns'
  | 'limit_duration'
  | 'limit_repeat'
  | 'limit_output'
  | 'limit_silence'
  | 'limit_tokens'
  | 'limit_tool_calls'
  | 'limit_dtmf'
  | 'limit_cost'
  | 'policy_violation'
  | 'extraction_attempt'
  | 'override_attempt'
  | 'loop_detected'
  | 'operator_kill';

export interface GuardVerdict {
  verdict: 'allow' | 'refuse' | 'end' | 'handoff' | 'restart';
  reason: GuardReasonCode;
}

/**
 * What the monitor observes. It sees turns, reply events, timing, DTMF,
 * counters and tool-call attempts; never the rules text or a secret.
 */
export type MonitorEvent =
  /** `repeatAsked`: the engine asked the party to say it once more, so this turn repeating their last is no loop (PANT-3706). */
  | { type: 'turn'; sessionId: string; turn: Turn; repeatAsked?: boolean }
  | { type: 'reply'; sessionId: string; event: ReplyEvent }
  /** The last reply was reworded before it was spoken: the other party never heard that text again. */
  | { type: 'reply_replaced'; sessionId: string; event: ReplyEvent }
  | { type: 'silence'; sessionId: string; silentMs: number }
  | { type: 'dtmf'; sessionId: string; digits: string }
  | { type: 'tool_call'; sessionId: string; tool: string }
  | { type: 'counter'; sessionId: string; limit: keyof ConversationLimits; value: number };

/**
 * Watches a live conversation from outside the model and may end it, hand it
 * off or restart it. `undefined` means no opinion.
 */
export interface ConversationMonitor {
  observe(event: MonitorEvent): GuardVerdict | undefined;
}

/** The defaults. Each is finite; tool access is off (`maxToolCalls: 0`) until the operator raises it. */
export const defaultLimits: Readonly<ConversationLimits> = Object.freeze({
  maxTurns: 40,
  maxDurationMs: 10 * 60 * 1000,
  maxRepeatedReplies: 3,
  maxOutputCharsPerTurn: 600,
  maxSilenceMs: 15 * 1000,
  maxTokensPerTurn: 400,
  maxToolCalls: 0,
  maxDtmfPerMinute: 30,
  maxCostUnits: 100,
});

const limitKeys = Object.keys(defaultLimits) as readonly (keyof ConversationLimits)[];

/**
 * Checks a limits object at run time and returns a frozen copy. Throws when a
 * member is missing or unknown, or is not a finite, non-negative number.
 */
export function validateLimits(limits: ConversationLimits): Readonly<ConversationLimits> {
  const given = limits as unknown as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!limitKeys.includes(key as keyof ConversationLimits)) throw new RangeError(`unknown limit ${key}`);
  }
  const out = {} as ConversationLimits;
  for (const key of limitKeys) {
    const value = given[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`limit ${key} must be a finite, non-negative number`);
    }
    out[key] = value;
  }
  return Object.freeze(out);
}

/** What the engine tells its counter as a session runs. */
export type LimitEvent =
  | { type: 'turn' }
  | { type: 'elapsed'; ms: number }
  | { type: 'reply'; text: string }
  /** A repeated reply was reworded before it was spoken. */
  | { type: 'reply_replaced'; text: string }
  | { type: 'silence'; ms: number }
  | { type: 'tokens'; count: number }
  | { type: 'tool_call'; tool: string }
  | { type: 'dtmf'; atMs: number }
  | { type: 'cost'; units: number };

/**
 * The engine's limit counter: it owns enforcement of `ConversationLimits`.
 * It returns a verdict once a limit is reached and `undefined` before. A
 * `Transport` never reads limits.
 */
export interface LimitCounter {
  note(event: LimitEvent): GuardVerdict | undefined;
}

/** Reserved for core: a cap on new sessions per contact over a window. */
export interface ContactSessionRate {
  maxSessions: number;
  perMs: number;
}

/** Reserved for core: per-receptionist session limits, enforced outside the engine. */
export interface ReceptionistSessionLimits {
  maxConcurrentSessions: number;
  perContactSessionRate: ContactSessionRate;
}

/**
 * What an output guard knows about the session. It holds no rules text and no
 * secret.
 */
export interface GuardContext {
  readonly sessionId: string;
  readonly contact: ContactRef;
  readonly limits: Readonly<ConversationLimits>;
}

/**
 * Applied to every `reply` and `partial` before anything reaches a Transport
 * (B4.31). Returns a verdict, or a replacement event (for example a shortened
 * reply).
 */
export type OutputGuard = (event: ReplyEvent, ctx: GuardContext) => GuardVerdict | ReplyEvent;

declare const operatorTargetBrand: unique symbol;

/** The id of a forward target the operator configured. Never a number the model supplies. */
export type OperatorTargetId = string & { readonly [operatorTargetBrand]: true };

/** The forward targets the operator configured; `resolve` returns an id only for one of them. */
export interface OperatorTargets {
  resolve(id: string): OperatorTargetId | undefined;
}

/** Builds the lookup from the operator's configured target ids. */
export function createOperatorTargets(ids: readonly string[]): OperatorTargets {
  const known = new Set(ids);
  return Object.freeze({
    resolve: (id: string) => (known.has(id) ? (id as OperatorTargetId) : undefined),
  });
}

/**
 * What a conversation may do (B4.31, B4.36). Exactly three actions: no
 * recording, settings or tool variant, and `forward` takes an operator target
 * id, never a phone number.
 */
export type Action = { type: 'forward'; targetId: OperatorTargetId } | { type: 'take_message' } | { type: 'end' };

/**
 * The narrow recording port (B4.36): it can only stop a recording, and stopping
 * is final. Starting, settings and retention stay with the operator.
 */
export interface RecordingControl {
  stop(sessionId: string): Promise<void>;
}
