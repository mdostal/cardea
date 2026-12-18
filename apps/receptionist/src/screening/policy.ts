// The screening policy the host plugs into the engine (s1-screening-policy):
// the trusted rules, the action gate and the opening line, all from one
// operator config.
import type { ScreeningConfig, ScreeningPolicy } from '../contracts/index.js';
import { createActionGate, type ScreeningGate, sanitiseFacts } from './gate.js';
import { nextRequiredQuestion, progressNotice } from './progress.js';
import {
  createAnsweringRulesProvider,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  type ScreeningRulesProvider,
} from './provider.js';
import type { AnsweringRules } from './rules-text.js';

export interface ScreeningPolicyHandle extends ScreeningPolicy {
  gate: ScreeningGate;
  readonly rulesHash: string;
  sanitiseFacts(facts: Readonly<Record<string, unknown>>): Record<string, string>;
  /** Which screening questions are answered and which are left, by id only. */
  progressNotice(facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>): string;
  /** The operator's wording of the first required question without an answer, if one is left. */
  nextRequiredQuestion(facts: Readonly<Record<string, unknown>>, known?: ReadonlySet<string>): string | undefined;
}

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
 * the meeting gives for each mode in place of the greeting. The gate and the questions are a call's.
 */
export function meetingScreeningPolicy(
  openingLine: (mode: 'screen' | 'message_only') => string,
): (config: ScreeningConfig, answering?: AnsweringRules) => ScreeningPolicyHandle {
  return (config, answering) => policyOver(config, createMeetingRulesProvider(config, answering), openingLine);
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
