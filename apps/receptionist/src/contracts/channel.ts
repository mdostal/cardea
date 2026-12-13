// Channel contracts (s1-contracts, D30, D32): one adapter capability, two
// kinds. A channel turns its sessions into engine turns through the
// `ConversationHost`; identity is the contact, never the channel session.
import type { ChannelTraits, ContactRef, ConversationOutcome, GuardVerdict, TurnHandler } from '@cardea/conversation';
import type { CallOutcome } from './outcome.js';

/** Starts one engine conversation for a channel session. */
export interface ConversationHost {
  begin(init: {
    channelSessionRef: string;
    contact: ContactRef;
    mode?: 'screen' | 'message_only';
  }): Promise<LiveConversation>;
}

/**
 * What a caller left after a forward failed, as the channel's message-only conversation took it
 * (s1-phone-twilio). Every field is what the caller stated: untrusted data, stored and never dialled.
 */
export interface MessageAfterForward {
  callerName?: string;
  callbackNumber?: string;
  reason?: string;
  note?: string;
}

/**
 * How the channel saw a conversation end; `finish` maps it, with the engine outcome, to one
 * `CallOutcome`. A forward that did not reach the operator may carry the message the channel then
 * took (`messageAfter`), which makes the outcome `message_taken` why `forward_failed`.
 */
export type EndHow =
  | { by: 'engine' }
  | { by: 'caller_hung_up' }
  | { by: 'forward_result'; result: ForwardResult; messageAfter?: MessageAfterForward };

/**
 * One running conversation as a channel drives it. `handler` takes each turn;
 * `tick` is polled for silence and duration limits; `signal` aborts when the
 * conversation ends from either side.
 */
export interface LiveConversation {
  readonly sessionId: string;
  readonly handler: TurnHandler;
  readonly signal: AbortSignal;
  tick(): GuardVerdict | undefined;
  outcome(): ConversationOutcome | undefined;
  finish(how: EndHow): Promise<CallOutcome>;
  /**
   * The channel is done with a conversation it will never `finish`, because the call's one outcome
   * is another conversation's (the message-only one after a failed forward). Nothing is recorded;
   * whoever follows the session live is told it is over. Optional, idempotent.
   */
  discard?(): void;
  /**
   * The caller spoke over the last reply and heard only `heardText` of it
   * (s1-carrier-speech-runtime). The next model call's history keeps the heard
   * part, not the whole reply. Optional until the engine turn loop provides it.
   */
  noteInterrupted?(heardText: string): void;
  /**
   * The receptionist's first line for this session (the greeting, or the
   * message-only line), which the channel shows or speaks before the first
   * turn (s1-console-channel). Optional for hosts that do not set one.
   */
  readonly openingLine?: string;
}

/** What every channel adapter has: its traits, a run loop over the host, and disposal. */
export interface ChannelAdapterBase {
  readonly traits: ChannelTraits;
  run(host: ConversationHost, signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
}

/** A text channel (kind `message`). */
export interface MessageChannelAdapter extends ChannelAdapterBase {
  readonly traits: ChannelTraits & { kind: 'message' };
}

/**
 * A forward target resolved by core from the operator's settings. It holds
 * the number to dial and is passed only to a channel, never on a
 * model-facing path; the model only ever sees `TargetRef` (id and label).
 */
export interface ResolvedTarget {
  id: string;
  label: string;
  e164: string;
}

/**
 * Turns a configured target id into the target to dial, or `undefined` when no such id is
 * configured (D42). Core builds it over the operator's settings; a live channel asks it at the
 * moment of the dial, by the id the engine's own outcome holds. It takes no number as input.
 */
export interface ForwardTargetResolver {
  resolve(targetId: string): Promise<ResolvedTarget | undefined>;
}

/** What a forward attempt achieved. `simulated` is a channel with no real transfer (the console). */
export interface ForwardResult {
  targetId: string;
  mode: 'cold' | 'warm' | 'simulated';
  reached: 'yes' | 'no' | 'unknown';
}

/** A live channel (kind `live`): a phone call or a meeting. It alone can forward. */
export interface LiveChannelAdapter extends ChannelAdapterBase {
  readonly traits: ChannelTraits & { kind: 'live' };
  forward(sessionId: string, target: ResolvedTarget, mode: 'cold' | 'warm'): Promise<ForwardResult>;
}
