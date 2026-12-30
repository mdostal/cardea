// The turn loop's shared types (s1-contracts). Behaviour arrives with
// s1-engine-turn-loop; these fix the shapes the application builds against.
import type { HistoryMessage } from '../llm.js';
import type { GuardVerdict } from '../safety-types.js';
import type { DecisionAction } from './actions.js';

/** The engine's only source of time. Tests pass a fake; the engine never reads a host clock itself. */
export interface Clock {
  now(): number;
}

/** Running totals for one conversation, kept in code outside the model. */
export interface ConversationCounters {
  dtmf: number;
  outputChars: number;
  inputTokens: number;
  outputTokens: number;
  costUnits: number;
  repeatedReplies: number;
  modelFailures: number;
  /** Model-proposed forwards to an id the operator did not configure, each downgraded to `take_message` (D42). */
  forwardsDowngraded: number;
}

/**
 * What the engine knows about a live conversation. `facts` are caller-stated
 * and untrusted; `history` is the conversation so far and is never a rules
 * channel.
 */
export interface ConversationState {
  readonly turns: number;
  readonly counters: Readonly<ConversationCounters>;
  readonly facts: Readonly<Record<string, string>>;
  readonly history: readonly HistoryMessage[];
  readonly ended: boolean;
}

/** How a conversation ended: the action taken, what caused it, and the guard verdict when one did. */
export interface ConversationOutcome {
  action: DecisionAction;
  cause: 'decision' | 'guard' | 'limit' | 'model_failure' | 'caller_ended';
  verdict?: GuardVerdict;
  /**
   * The scripted line the engine closed with, when it closed with one. A
   * conversation ended by `tick` has no turn to yield it from, so the channel
   * speaks it from here.
   */
  finalLine?: string;
}

/**
 * The application's hook on a proposed action. It may pass the action or
 * downgrade it (for example a forward to `take_message`); it never adds a
 * target or a number. It may also withhold the action with `null`: the
 * conversation then goes on, and the model's line, written for the action, is
 * replaced by `ScriptedLines.withheld`, or not said at all when there is none.
 */
export type ActionGate = (action: DecisionAction, state: ConversationState) => DecisionAction | GateHold | null;

/**
 * What a gate answers when the action is right but too early (PANT-4292): the conversation goes on, and the model is
 * asked for its line once more in the same turn, with `notice` saying what is still missing. `notice` holds no text
 * the other party stated. `ask` is said only when the model gives no other line.
 */
export interface GateHold {
  readonly type: 'hold';
  readonly notice: string;
  readonly ask: string;
}

export const isHold = (gated: DecisionAction | GateHold | null): gated is GateHold => gated?.type === 'hold';

/** A forward target the operator configured, as the engine sees it: an id and a label, never a number. */
export interface TargetRef {
  id: string;
  label: string;
}
