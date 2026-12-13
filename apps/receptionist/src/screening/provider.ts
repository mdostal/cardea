// The screening RulesProvider (s1-screening-policy): the only producer of the
// receptionist's `TrustedRules`. Its sole input is the operator's screening
// config; facts, turns and memory are not parameters, so caller content
// cannot reach the rules or change their hash (catalogue case 4).
import { createRulesProvider, type RulesProvider, rulesHash, type TrustedRules } from '@cardea/conversation';
import type { ScreeningConfig } from '../contracts/index.js';
import {
  ANSWERING_RULES_VERSION,
  type AnsweringRules,
  fixedRulesText,
  operatorBlockText,
  RULES_VERSION,
} from './rules-text.js';

export interface ScreeningRulesProvider extends RulesProvider {
  /** SHA-256 of the rules text, which starts with the rules version. */
  readonly rulesHash: string;
  readonly version: string;
}

/** Builds the rules once, from the config as it is now. */
function provide(config: ScreeningConfig, version: string, answering?: AnsweringRules): ScreeningRulesProvider {
  const provider = createRulesProvider({
    shipped: fixedRulesText(config.forwardTargets.length > 0, version, answering),
    operator: [operatorBlockText(config)],
  });
  const rules: TrustedRules = provider.rules();
  return Object.freeze({ rules: () => rules, rulesHash: rulesHash(rules), version });
}

/** The rules of a receptionist that answers no questions. `version` is for tests of the version bump; production uses `RULES_VERSION`. */
export function createScreeningRulesProvider(
  config: ScreeningConfig,
  version: string = RULES_VERSION,
): ScreeningRulesProvider {
  return provide(config, version);
}

/** The rules of a receptionist that may answer questions from its public knowledge. */
export function createAnsweringRulesProvider(
  config: ScreeningConfig,
  answering: AnsweringRules,
): ScreeningRulesProvider {
  return provide(config, ANSWERING_RULES_VERSION, answering);
}
