// The application's adapter contracts (s1-contracts). Application-internal. The calendar, meeting-join and
// message-channel contracts are frozen; of the others, a runtime that needs more adds optional members in
// its own story.
export * from './booking.js';
export * from './calendar.js';
export {
  type ChannelAdapterBase,
  type ConversationHost,
  type EndHow,
  type ExternalAuthor,
  type ForwardResult,
  type ForwardTargetResolver,
  type InboundEvent,
  type InboundMail,
  type InboundSink,
  type LiveChannelAdapter,
  type LiveConversation,
  type MailAuthResult,
  MESSAGE_CHANNEL_CONTRACT,
  type MessageAfterForward,
  type MessageChannelAdapter,
  type MessageChannelParts,
  type MessageKindChannel,
  NUMBER_CHECKS,
  type NumberCheck,
  type ResolvedTarget,
  type ThreadRef,
} from './channel.js';
export * from './character.js';
export { type ContactIdKind, deriveContactId } from './contact.js';
export * from './meeting.js';
export {
  closingWords,
  NEVER_SILENT_LINES,
  type NeverSilentLines,
  WAIT_LINE_AFTER_MS,
  WAIT_LINES,
  type WaitLines,
  waitLines,
} from './never-silent.js';
export {
  type CarrierCall,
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
export {
  DMARC_RESULTS,
  type DmarcResult,
  type InboundRoute,
  type MailAuthentication,
  type RecipientIdentity,
} from './recipient.js';
export {
  CHATTINESS,
  CHATTINESS_DEFAULT,
  type CharacterManner,
  type CharacterPersonaConfig,
  type Chattiness,
  chattinessOf,
  type DeskOffer,
  type EnquiryKind,
  type FrontDesk,
  HEAR_OUT_KEEP_MIN,
  type HeardKind,
  type HouseRules,
  OFFER_KINDS,
  type OfferKind,
  type PercentRange,
  type ScreeningConfig,
  type ScreeningPolicy,
  SELLER_HANDLING_DEFAULT,
  SELLER_HANDLINGS,
  SELLERS_DEFAULT_SIGNS,
  SELLERS_KEEP_LIMIT,
  SELLERS_SIGN_MAX,
  SELLERS_SIGNS_MAX,
  SELLERS_STANDING_OFFER_MAX,
  type SellerHandling,
  type SellersConfig,
} from './screening.js';
export {
  assertValidStorageKey,
  STORAGE_CAPABILITY,
  type StorageAdapter,
  type StorageCategory,
  type StorageEntry,
  StorageKeyError,
  type StorageSnapshot,
} from './storage.js';
export {
  LANGUAGE_CODE,
  TRANSLATION_CAPABILITY,
  type TranslateRequest,
  type TranslateResult,
  type Translator,
} from './translation.js';
export type { RuntimeCapabilities, RuntimeEvent, VoiceRuntimeAdapter } from './voice-runtime.js';
