// The screening policy the host plugs into the engine (s1-screening-policy):
// the trusted rules, the action gate and the opening line, all from one
// operator config.
import type { ScreeningConfig, ScreeningPolicy } from '../contracts/index.js';
import { createActionGate, type ScreeningGate, sanitiseFacts } from './gate.js';
import { createScreeningRulesProvider } from './provider.js';

export interface ScreeningPolicyHandle extends ScreeningPolicy {
  gate: ScreeningGate;
  readonly rulesHash: string;
  sanitiseFacts(facts: Readonly<Record<string, unknown>>): Record<string, string>;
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
  });
}
