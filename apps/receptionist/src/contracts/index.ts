// The application's adapter contracts (s1-contracts). Application-internal
// and unstable: a runtime that needs more adds optional members in its own
// story.
export type {
  ChannelAdapterBase,
  ConversationHost,
  EndHow,
  ForwardResult,
  LiveChannelAdapter,
  LiveConversation,
  MessageChannelAdapter,
  ResolvedTarget,
} from './channel.js';
export { type ContactIdKind, deriveContactId } from './contact.js';
export type { NumberOffer, NumbersAdapter, OwnedNumber } from './numbers.js';
export type { CallOutcome, MessageRecord, MessageStorePort, OutcomeSink } from './outcome.js';
export type { ScreeningConfig, ScreeningPolicy } from './screening.js';
export type { RuntimeCapabilities, RuntimeEvent, VoiceRuntimeAdapter } from './voice-runtime.js';
