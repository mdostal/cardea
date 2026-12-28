// The action gate (s1-screening-policy, D38 layer two, D42): the model
// proposes, code decides. A forward passes only to a configured target id and
// only once every required question has an answer; anything else becomes
// take_message. select and send_link also wait for the required answers.
// take_message and end always pass.
import type { ConversationState, DecisionAction } from '@cardea/conversation';
import type { ScreeningConfig } from '../contracts/index.js';
import { stripControl } from './config.js';

/** Longest fact value kept, in characters. */
export const FACT_VALUE_MAX = 200;

/** Why the gate turned a forward into a message. */
export type GateReason = 'screening incomplete' | 'no such target';

export interface GateResult {
  action: DecisionAction;
  /** Set when the gate changed the proposed action. */
  reason?: GateReason;
}

/** The engine's `ActionGate`, plus `check`, which also says why an action was changed. It never withholds one. */
export type ScreeningGate = ((
  action: DecisionAction,
  state: ConversationState,
  known?: ReadonlySet<string>,
) => DecisionAction) & {
  /** `known`: ids answered by what the receptionist held about the caller at the start (PANT-3001). */
  check(action: DecisionAction, facts: Readonly<Record<string, string>>, known?: ReadonlySet<string>): GateResult;
};

/** A gate that may also withhold an action, as a meeting's does (PANT-2716). */
export type PolicyGate = ((
  action: DecisionAction,
  state: ConversationState,
  known?: ReadonlySet<string>,
) => DecisionAction | null) &
  Pick<ScreeningGate, 'check'>;

/**
 * Keeps only facts named by a screening question, with control characters
 * stripped and values cut to 200 characters. Caller-stated and untrusted.
 */
export function sanitiseFacts(
  config: ScreeningConfig,
  facts: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const { id } of config.questions) {
    if (!Object.hasOwn(facts, id)) continue;
    const value = facts[id];
    if (typeof value !== 'string') continue;
    out[id] = stripControl(value).slice(0, FACT_VALUE_MAX);
  }
  return out;
}

export function createActionGate(config: ScreeningConfig): ScreeningGate {
  const targets = new Set(config.forwardTargets.map((t) => t.id));
  const required = config.questions.filter((q) => q.required).map((q) => q.id);

  const check = (
    action: DecisionAction,
    facts: Readonly<Record<string, string>>,
    known: ReadonlySet<string> = new Set(),
  ): GateResult => {
    const complete = (): boolean => {
      const answered = sanitiseFacts(config, facts);
      return required.every((id) => known.has(id) || (answered[id] ?? '') !== '');
    };
    if (action.type === 'select' || action.type === 'booking_reschedule') {
      if (!complete()) return downgrade('screening incomplete');
      return { action: { type: action.type, optionId: action.optionId } };
    }
    if (action.type === 'send_link') {
      // Like picking a time: only once the required questions are answered.
      if (!complete()) return downgrade('screening incomplete');
      return { action: { type: 'send_link' } };
    }
    if (action.type !== 'forward') return { action };
    if (!targets.has(action.targetId)) return downgrade('no such target');
    if (!complete()) return downgrade('screening incomplete');
    return { action: { type: 'forward', targetId: action.targetId } };
  };

  const gate = (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>): DecisionAction =>
    check(action, state.facts, known).action;
  return Object.assign(gate, { check });
}

function downgrade(reason: GateReason): GateResult {
  return { action: { type: 'take_message', message: {} }, reason };
}
