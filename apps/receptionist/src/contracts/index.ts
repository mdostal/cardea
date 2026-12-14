// The application's adapter contracts (s1-contracts). Application-internal
// and unstable: a runtime that needs more adds optional members in its own
// story.
export * from './calendar.js';
export type {
  ChannelAdapterBase,
  ConversationHost,
  EndHow,
  ExternalAuthor,
  ForwardResult,
  ForwardTargetResolver,
  InboundEvent,
  InboundSink,
  LiveChannelAdapter,
  LiveConversation,
  MessageAfterForward,
  MessageChannelAdapter,
  MessageChannelParts,
  MessageKindChannel,
  ResolvedTarget,
  ThreadRef,
} from './channel.js';
export { type ContactIdKind, deriveContactId } from './contact.js';
export * from './meeting.js';
export {
  NUMBERS_SEARCH_CAP,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type NumbersErrorKind,
  type OwnedNumber,
  type PurchaseConfirmation,
} from './numbers.js';
export {
  type CallMemoryNote,
  type CallOutcome,
  type MessageRecord,
  type MessageStorePort,
  OPERATOR_ENDED,
  type OutcomeSink,
} from './outcome.js';
export type {
  PublicHttpHandler,
  PublicRequest,
  PublicResponse,
  PublicSocket,
  PublicSocketHandler,
  RoutedAdapterInstance,
  RouteHandlers,
} from './public-routes.js';
export type { ScreeningConfig, ScreeningPolicy } from './screening.js';
export {
  LANGUAGE_CODE,
  TRANSLATION_CAPABILITY,
  type TranslateRequest,
  type TranslateResult,
  type Translator,
} from './translation.js';
export type { RuntimeCapabilities, RuntimeEvent, VoiceRuntimeAdapter } from './voice-runtime.js';
