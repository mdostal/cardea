export type { AdapterDescriptor, RouteTemplate, SecretDeclaration } from './capabilities/descriptor.js';
export { ENGINE_CAPABILITY_IDS, type EngineCapabilityId } from './capabilities/ids.js';
export { createRegistry, RESERVED_OPERATOR_TOKEN_NAME, type Registry } from './capabilities/registry.js';
export {
  createResolver,
  type ResolveResult,
  type Resolver,
  type ResolverChoice,
  type ResolverOptions,
} from './capabilities/resolver.js';
export {
  adapterStorageKey,
  createDoctorContext,
  createScope,
  type Scope,
  type ScopeStorage,
} from './capabilities/scope.js';
export {
  ADAPTER_ID_GRAMMAR,
  assertSecretValue,
  decodeSecretKey,
  encodeSecretKey,
  INSTALL_SCOPE,
  isAdapterId,
  isSecretName,
  isSecretScope,
  parseSecretKey,
  SECRET_ENV_PREFIX,
  type SecretKey,
  secretKey,
} from './capabilities/secret-keys.js';
export {
  createScopedSecrets,
  type ScopedSecrets,
  type ScopedSecretsOptions,
  type SecretBackend,
} from './capabilities/secrets.js';
export type { DoctorContext, DoctorFinding } from './doctor-types.js';
export { createEarlyModel } from './early-model.js';
export {
  type EarlyCall,
  type EarlyLlmAdapter,
  type HistoryMessage,
  type LlmAdapter,
  LlmError,
  type LlmErrorKind,
  type LlmRequest,
  type LlmResponse,
  startsEarly,
} from './llm.js';
export {
  ActionSchema,
  DECISION_CAPS,
  type DecisionAction,
  type FrontMove,
  THOUGHT_CAPS,
  type ThoughtDecision,
  type TurnDecision,
  TurnDecisionSchema,
} from './loop/actions.js';
export {
  BRAIN_DEFAULTS,
  type BrainConfig,
  isFollowUp,
  type ThoughtEvent,
  type ThoughtRecord,
} from './loop/brain.js';
export {
  CONTEXT_HOOK_MAX_CHARS,
  CONTEXT_NOTICES_MAX_CHARS,
  type Conversation,
  type ConversationConfig,
  type ConversationMemory,
  createConversation,
  DEFAULT_MODEL_TIMEOUT_MS,
  type EarlyAsk,
  type ExchangedLine,
  hookParts,
  MEMORY_PART_MAX_CHARS,
  REMEMBERED_MAX_CHARS,
  type ScriptedLines,
} from './loop/conversation.js';
export {
  askedAnythingElse,
  maybeLeaving,
  onlyGoodbye,
  saidGoodbye,
  saidSomething,
  saysGoodbye,
} from './loop/goodbye.js';
export { beforeParting } from './loop/holding.js';
export type { BrainAnswer, JobKind, PreparedNotes } from './loop/jobs.js';
export {
  costUnits,
  createLimitCounter,
  type EngineLimitCounter,
  type LimitTotals,
  normaliseReply,
} from './loop/limit-counter.js';
export { buildModelInput, type SystemNoticePart, systemNotice } from './loop/model-input.js';
export type { QuietLines } from './loop/quiet.js';
export type {
  ActionGate,
  Clock,
  ConversationCounters,
  ConversationOutcome,
  ConversationState,
  GateHold,
  TargetRef,
} from './loop/types.js';
export {
  type ConversationRecordInput,
  type ConversationTurnInput,
  type ExportRecord,
  type ForgetReport,
  type KnowledgeEdge,
  type KnowledgeGraph,
  type KnowledgeKey,
  type KnowledgeKeyKind,
  type KnowledgeNode,
  type KnowledgeNodeInput,
  type KnowledgePropValue,
  type MemoryCapability,
  type MemoryEntry,
  type MemoryFeatures,
  type MemoryGetOptions,
  type MemoryProvenance,
  type MemoryPutOptions,
  MemoryRefusedError,
  type MemoryScopeKind,
  type MemoryVisibility,
  type MemoryWriter,
  mayHoldPrivate,
  type RecallOptions,
  type RecallPassage,
  type SearchHit,
} from './memory/contract.js';
// `brainPart` is the engine's own: nothing outside it may make a thought.
export { type BrainPart, type MemoryPart, memoryPart, type ToolPart, toolPart } from './parts.js';
export {
  isRealtimeFunction,
  REALTIME_ARGUMENTS,
  REALTIME_FUNCTION_NAMES,
  REALTIME_FUNCTIONS,
  type RealtimeFunctionDeclaration,
  type RealtimeFunctionName,
} from './realtime/functions.js';
export {
  createRealtimeGovernor,
  LOOK_UP_QUERY_MAX_CHARS,
  REALTIME_CALLS_PER_TURN,
  realtimeCostUnits,
} from './realtime/governor.js';
export type {
  RealtimeCostMapping,
  RealtimeFunctionCall,
  RealtimeFunctionResult,
  RealtimeGovernor,
  RealtimeGovernorConfig,
  RealtimeInput,
  RealtimeLogEntry,
  RealtimeResultCode,
  RealtimeUsage,
  RealtimeVerdict,
} from './realtime/types.js';
export {
  MAX_ROUTE_TEMPLATES,
  ROUTE_SUFFIX_GRAMMAR,
  type RouteTemplateShape,
  routesViolation,
} from './route-grammar.js';
export { createRulesProvider, type RulesProvider, type RulesSource, rulesHash, type TrustedRules } from './rules.js';
export { agreesToTerms } from './safety/agreement.js';
export { CONFIDENTIAL_RUN_WORDS, firstNumberLimits, PROTECTED_RUN_WORDS } from './safety/defaults.js';
export {
  createOutputGuard,
  createOutputMatcher,
  type GuardFinding,
  type GuardMatcher,
  numbersInText,
  type OutputGuardOptions,
  type OutputMatcher,
  type StreamingMatcher,
} from './safety/guard.js';
export { claimsHuman } from './safety/human-claim.js';
export { createDeterministicMonitor, type DeterministicMonitorOptions, MONITOR_VERSION } from './safety/monitor.js';
export { digitsOf, normaliseText, wordsOf } from './safety/normalise.js';
export { commitsToFigure, pricesInText, repeatsTheirs, sentencesIn, spelledToDigits } from './safety/prices.js';
export type { SafetyCheck, VerdictRecord, VerdictSink } from './safety/sink.js';
export {
  type Action,
  type ContactSessionRate,
  type ConversationLimits,
  type ConversationMonitor,
  createOperatorTargets,
  defaultLimits,
  type GuardContext,
  type GuardReasonCode,
  type GuardVerdict,
  type LimitCounter,
  type LimitEvent,
  type ModelInput,
  type MonitorEvent,
  type OperatorTargetId,
  type OperatorTargets,
  type OutputGuard,
  type ReceptionistSessionLimits,
  type RecordingControl,
  validateLimits,
} from './safety-types.js';
export { Secret } from './secret.js';
export { type AdapterSelector, defaultSelector, type SelectorContext } from './selector.js';
export { runTurnWithSession, type SessionContext } from './session.js';
export {
  type HeardPhrase,
  type ListenRequest,
  STT_ENCODINGS,
  type SttAdapter,
  type SttEncoding,
  SttError,
  type SttErrorKind,
  type SttStream,
} from './stt.js';
export type { Transport } from './transport.js';
export type { NoToolsMarker } from './trust/no-tools.js';
export { composeRules, FIXED_RULES, type FixedRules } from './trust/rules-default.js';
export {
  SPEECH_FORMATS,
  type SpeechAudio,
  type SpeechFormat,
  type SpeechRequest,
  speechFormatOf,
  type TtsAdapter,
  TtsError,
  type TtsErrorKind,
} from './tts.js';
export type {
  ChannelFeature,
  ChannelKind,
  ChannelTraits,
  ContactRef,
  ContentOrigin,
  ContentPart,
  Reply,
  ReplyEvent,
  Turn,
  TurnHandler,
} from './turn.js';
export { TERMINATE_DEADLINE_MS, type TerminateOptions, type VoiceRuntimeContract } from './voice-runtime.js';
export type {
  AdapterGuide,
  Answers,
  GuideCheckResult,
  GuideFetch,
  GuideStep,
  GuideValue,
  WizardField,
  WizardStep,
} from './wizard-types.js';
