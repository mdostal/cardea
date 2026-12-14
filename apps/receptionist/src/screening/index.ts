// The receptionist's screening behaviour (s1-screening-policy).
export {
  DEFAULT_QUESTIONS,
  type ForwardTarget,
  numbersOf,
  parseScreeningConfig,
  SCREENING_CAPS,
  ScreeningConfigError,
  type ScreeningConfigIssue,
  ScreeningConfigSchema,
  type ScreeningSetup,
} from './config.js';
export {
  createActionGate,
  FACT_VALUE_MAX,
  type GateReason,
  type GateResult,
  type ScreeningGate,
  sanitiseFacts,
} from './gate.js';
export { createScreeningPolicy, meetingScreeningPolicy, type ScreeningPolicyHandle } from './policy.js';
export {
  createAnsweringRulesProvider,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  type ScreeningRulesProvider,
} from './provider.js';
export { ANSWERING_RULES_VERSION, type AnsweringRules, MEETING_RULES_SUFFIX, RULES_VERSION } from './rules-text.js';
export { type ConfigSource, fileConfigSource } from './source.js';
export { isStated } from './stated.js';
