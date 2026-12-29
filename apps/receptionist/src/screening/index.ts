// The receptionist's screening behaviour (s1-screening-policy).
export { type AnswerKind, answerKind, answersQuestion } from './answer-shape.js';
export {
  ASK_LIMIT,
  type AskedTracker,
  asksFor,
  createAskedTracker,
  isAsking,
  type KnownLine,
  knownFromCard,
  type NameAnswer,
  PASS_ON_LINE,
} from './asked.js';
export { CHARACTER_PART_HEADER, CHARACTER_PART_MAX, characterPartLines, mannerSayables } from './character-part.js';
export {
  DEFAULT_PERSONA_TONE,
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
  asksWhatYouDo,
  BRIDGE_MAX,
  DEFAULT_OFFERS,
  type DeskAbilities,
  deskAbilities,
  deskFor,
  deskNotice,
  OFFERS_SHOWN_MAX,
  offersFor,
} from './desk.js';
export {
  createActionGate,
  FACT_VALUE_MAX,
  type GateReason,
  type GateResult,
  type ScreeningGate,
  sanitiseFacts,
} from './gate.js';
export {
  PARTNER_DIRECTION_QUESTION,
  PARTNER_DIRECTIONS,
  type PartnerDirection,
  type PartnerTurnState,
  partnerReply,
  partnerTurn,
} from './partner-turn.js';
export {
  createPitchController,
  extraNumbersInPitchReply,
  formatChanceSummary,
  isPitchReplyAllowed,
  PITCH_CLOSING_LINE,
  PITCH_COUNTER_OFFER_LINE,
  PITCH_DECLINE_LINE,
  PITCH_NOTED_LINE,
  PITCH_ONE_PAGER_LINE,
  type PitchController,
  type PitchReplyDecision,
} from './pitch.js';
export { createScreeningPolicy, meetingScreeningPolicy, NAME_FACT, type ScreeningPolicyHandle } from './policy.js';
export {
  createAnsweringRulesProvider,
  createMeetingRulesProvider,
  createScreeningRulesProvider,
  type MeetingStance,
  type ScreeningRulesProvider,
} from './provider.js';
export {
  ALWAYS_THROUGH_LINE,
  ANSWERING_RULES_VERSION,
  type AnsweringRules,
  audienceText,
  CHATTINESS_RULES_SUFFIX,
  deskSectionOf,
  FILLERS_RULES_SUFFIX,
  fixedRulesText,
  HEAR_OUT_RULES_SUFFIX,
  hostingMannerText,
  MEETING_HOST_RULES_SUFFIX,
  MEETING_RULES_SUFFIX,
  MEETING_STANCE_RULES_SUFFIX,
  mannerText,
  ONE_PAGER_LINE,
  OPERATOR_BLOCK_START,
  PARTNER_DIRECTION_LINE,
  RULES_VERSION,
  referralTermsText,
  SELLERS_RULES_SUFFIX,
  SPEECH_RULES_SUFFIX,
  speechRulesText,
  standingOfferLine,
  takingPartMannerText,
} from './rules-text.js';
export { type ConfigSource, fileConfigSource } from './source.js';
export { speechHold } from './speech-hold.js';
export { isStated } from './stated.js';
