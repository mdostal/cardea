// The screening policy the host plugs into the engine (s1-screening-policy):
// the trusted rules, the action gate and the opening line, all from one
// operator config.
import type { ScreeningConfig, ScreeningPolicy } from '../contracts/index.js';
import { createActionGate, type ScreeningGate, sanitiseFacts } from './gate.js';
import { nextRequiredQuestion, progressNotice } from './progress.js';
import { createScreeningRulesProvider } from './provider.js';

export interface ScreeningPolicyHandle extends ScreeningPolicy {
  gate: ScreeningGate;
  readonly rulesHash: string;
  sanitiseFacts(facts: Readonly<Record<string, unknown>>): Record<string, string>;
  /** Which screening questions are answered and which are left, by id only. */
  progressNotice(facts: Readonly<Record<string, unknown>>): string;
  /** The operator's wording of the first required question without an answer, if one is left. */
  nextRequiredQuestion(facts: Readonly<Record<string, unknown>>): string | undefined;
}

export function createScreeningPolicy(config: ScreeningConfig): ScreeningPolicyHandle {
  const provider = createScreeningRulesProvider(config);
  const messageOnly = `Hello, this is the automated assistant for ${config.receptionistName}. ${config.receptionistName} is not taking calls right now, but I can take a message. May I have your name?`;
  return Object.freeze({
    rules: provider.rules,
    rulesHash: provider.rulesHash,
    gate: createActionGate(config),
    openingLine: (mode: 'screen' | 'message_only') => (mode === 'screen' ? config.greeting : messageOnly),
    sanitiseFacts: (facts: Readonly<Record<string, unknown>>) => sanitiseFacts(config, facts),
    progressNotice: (facts: Readonly<Record<string, unknown>>) => progressNotice(config, facts),
    nextRequiredQuestion: (facts: Readonly<Record<string, unknown>>) => nextRequiredQuestion(config, facts),
  });
}
