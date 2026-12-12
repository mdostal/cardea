// Conversation-safety ports (D38, D42). Types only here; the behaviour and
// its tests come in f4-safety-types.
import type { ReplyEvent, Turn } from './turn.js';

/** Hard budgets enforced in code outside the model. Every member is required and finite. */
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
  | { type: 'turn'; sessionId: string; turn: Turn }
  | { type: 'reply'; sessionId: string; event: ReplyEvent }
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
