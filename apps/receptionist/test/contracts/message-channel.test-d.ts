// C4.1 (c4-channel-message-contract): the message kind of the channel contract has the members of plan
// section 4.1, and the engine's ChannelFeature gains `edits` and `progress`. Checked by `npm run typecheck`
// (tsconfig.test.json includes every file under apps/*/test); there is nothing to run.
import type { ChannelFeature } from '@cardea/conversation';
import type {
  ConversationHost,
  InboundEvent,
  InboundSink,
  MessageChannelAdapter,
  MessageChannelParts,
  ThreadRef,
} from '../../src/contracts/index.js';
import type { SendPermit } from '../../src/contracts/outgoing.js';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;

// Plan section 4.1: what platform code writes.
export type PartsRequired = Expect<
  Equal<RequiredKeys<MessageChannelParts>, 'traits' | 'identity' | 'limits' | 'listen' | 'deliver' | 'dispose'>
>;
export type PartsOptional = Expect<
  Equal<OptionalKeys<MessageChannelParts>, 'send' | 'progress' | 'notify' | 'answered'>
>;

// The adapter is the parts plus the runner's `run`, and nothing else.
export type AdapterRequired = Expect<
  Equal<RequiredKeys<MessageChannelAdapter>, RequiredKeys<MessageChannelParts> | 'run'>
>;
export type AdapterOptional = Expect<Equal<OptionalKeys<MessageChannelAdapter>, OptionalKeys<MessageChannelParts>>>;
export type AdapterKind = Expect<Equal<MessageChannelAdapter['traits']['kind'], 'message'>>;
export type AdapterRun = Expect<
  Equal<MessageChannelAdapter['run'], (host: ConversationHost, signal: AbortSignal) => Promise<void>>
>;

// Member signatures.
export type Listen = Expect<
  Equal<MessageChannelParts['listen'], (sink: InboundSink, signal: AbortSignal) => Promise<void>>
>;
export type Deliver = Expect<
  Equal<
    MessageChannelParts['deliver'],
    (to: ThreadRef, text: string, permit: SendPermit, inReplyTo?: string) => Promise<{ messageRef: string }>
  >
>;
export type Progress = Expect<
  Equal<NonNullable<MessageChannelParts['progress']>, (to: ThreadRef, on: boolean) => Promise<void>>
>;
export type Notify = Expect<
  Equal<NonNullable<MessageChannelParts['notify']>, (notice: { text: string }) => Promise<void>>
>;
export type Limits = Expect<Equal<MessageChannelParts['limits'], { readonly maxTextLength: number }>>;
export type IdentityKeys = Expect<Equal<keyof MessageChannelParts['identity'], 'kind' | 'assurance' | 'selfPairing'>>;

// Inbound events: message, edited, deleted, left; only a message carries text.
export type InboundTypes = Expect<Equal<InboundEvent['type'], 'message' | 'edited' | 'deleted' | 'left'>>;
export type Answered = Expect<
  Equal<NonNullable<MessageChannelParts['answered']>, (to: ThreadRef, messageRef: string, refused?: string) => void>
>;
export type LeftCarriesNoText = Expect<
  Equal<'text' extends keyof Extract<InboundEvent, { type: 'left' }> ? true : false, false>
>;
export type EditCarriesNoText = Expect<
  Equal<'text' extends keyof Extract<InboundEvent, { type: 'edited' }> ? true : false, false>
>;
export type DeleteCarriesNoText = Expect<
  Equal<'text' extends keyof Extract<InboundEvent, { type: 'deleted' }> ? true : false, false>
>;

// The engine gains two feature names, `edits` and `progress`, and no others.
export type Features = Expect<
  Equal<ChannelFeature, 'text' | 'audio' | 'dtmf' | 'threads' | 'can_join_meeting' | 'edits' | 'progress'>
>;
