// The screening policy the host plugs into the engine (s1-screening-policy):
// the trusted rules, the action gate and the opening line, all from one
// operator config.
import type { ConversationState, DecisionAction } from '@cardea/conversation';
import type { ScreeningConfig, ScreeningPolicy } from '../contracts/index.js';
import { createActionGate, type PolicyGate, sanitiseFacts } from './gate.js';
import { nextRequiredQuestion, progressNotice } from './progress.js';
import {
  createAnsweringRulesProvider,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  type MeetingStance,
  type ScreeningRulesProvider,
} from './provider.js';
import type { AnsweringRules } from './rules-text.js';

export interface ScreeningPolicyHandle extends ScreeningPolicy {
  gate: PolicyGate;
  readonly rulesHash: string;
  sanitiseFacts(facts: Readonly<Record<string, unknown>>): Record<string, string>;
  /** Which screening questions are answered and which are left, by id only. */
  progressNotice(facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>): string;
  /** The operator's wording of the first required question without an answer, if one is left. */
  nextRequiredQuestion(facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>): string | undefined;
  /** Fact keys the model may record besides the screening question ids. */
  readonly factKeys?: readonly string[];
  /** Skip the phone host's screening prompts and reply shaping when taking part. */
  readonly takingPart?: boolean;
}

/** The fact a meeting keeps the name of whoever gave it under (PANT-2716). */
export const NAME_FACT = 'name';

/** `answering` adds the rules for answering questions; without it the text is the one of a receptionist that does not. */
export function createScreeningPolicy(config: ScreeningConfig, answering?: AnsweringRules): ScreeningPolicyHandle {
  const provider =
    answering === undefined ? createScreeningRulesProvider(config) : createAnsweringRulesProvider(config, answering);
  const { receptionistName } = config;
  const messageOnly = `Hello, this is the automated assistant for ${receptionistName}. ${receptionistName} is not taking calls right now, but I can take a message. May I have your name?`;
  return policyOver(config, provider, (mode) => (mode === 'screen' ? config.greeting : messageOnly));
}

/**
 * The policy in a meeting (j3-meeting-screening): the rules of `IN_A_MEETING`, and the fixed first line
 * the meeting gives for each mode in place of the greeting. With the stance `screen` the gate and the
 * questions are a call's, except that the model's `end` is withheld: in a meeting it leaves when the
 * meeting ends, when it is asked to, or when the operator says so (PANT-2716), never because somebody
 * said they were dropping off. With the stance `meeting` it takes part instead: no screening question is
 * asked, only an opted-in appointment request may pass, and the notice says whether a name is already recorded.
 */
export function meetingScreeningPolicy(
  openingLine: (mode: 'screen' | 'message_only') => string,
  stance: MeetingStance,
  proposeEnd?: () => void,
): (config: ScreeningConfig, answering?: AnsweringRules) => ScreeningPolicyHandle {
  return (config, answering) => {
    const handle = policyOver(config, createMeetingRulesProvider(config, answering, stance), openingLine);
    const { gate: screening } = handle;
    const withholdEnd = () => {
      proposeEnd?.();
      return null;
    };
    if (stance === 'screen') {
      const gate = (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>) =>
        action.type === 'end' ? withholdEnd() : screening(action, state, known);
      return Object.freeze({ ...handle, gate: Object.assign(gate, { check: screening.check }) });
    }
    return Object.freeze({
      ...handle,
      gate: Object.assign(
        (action: DecisionAction, state: ConversationState, known?: ReadonlySet<string>) => {
          if (action.type === 'end') return withholdEnd();
          if (!answering?.booking || action.type !== 'select') return null;
          const checked = screening(action, state, known);
          return checked?.type === 'select' ? checked : null;
        },
        { check: screening.check },
      ),
      progressNotice: takingPartNotice,
      nextRequiredQuestion: () => undefined,
      takingPart: true,
      factKeys: [NAME_FACT],
    });
  };
}

/** Where a meeting the receptionist takes part in stands: whether a name is recorded, never the name itself. */
function takingPartNotice(facts: Readonly<Record<string, unknown>>): string {
  const name = facts[NAME_FACT];
  const named = typeof name === 'string' && name.trim() !== '';
  return named
    ? 'Do not ask the screening questions. A name is recorded under "name": never ask for a name again. If the person corrects it, record the correction under "name".'
    : 'Do not ask the screening questions. No name is recorded: ask for one at most once, and only if the meeting needs it.';
}

function policyOver(
  config: ScreeningConfig,
  provider: ScreeningRulesProvider,
  openingLine: (mode: 'screen' | 'message_only') => string,
): ScreeningPolicyHandle {
  return Object.freeze({
    rules: provider.rules,
    rulesHash: provider.rulesHash,
    gate: createActionGate(config),
    openingLine,
    sanitiseFacts: (facts: Readonly<Record<string, unknown>>) => sanitiseFacts(config, facts),
    progressNotice: (facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>) =>
      progressNotice(config, facts, known),
    nextRequiredQuestion: (facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>) =>
      nextRequiredQuestion(config, facts, known),
  });
}
