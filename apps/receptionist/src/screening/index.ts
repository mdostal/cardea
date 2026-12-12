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
export { createScreeningPolicy, type ScreeningPolicyHandle } from './policy.js';
export { createScreeningRulesProvider, type ScreeningRulesProvider } from './provider.js';
export { RULES_VERSION } from './rules-text.js';
export {
  type ConfigSource,
  fileConfigSource,
  SCREENING_SETTINGS_VERSION,
  type ScreeningSettingsDocument,
  type ScreeningSettingsScope,
  type SettingsConfigSource,
  settingsConfigSource,
} from './source.js';
