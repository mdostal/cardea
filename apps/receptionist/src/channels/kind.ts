// Which kind of channel a descriptor creates (channels plan 4.2). The engine's descriptor has no
// kind, and an adapter's traits are only known once it is created, so a text channel's descriptor
// says so with one extra property the registry ignores: `channelKind: 'message'`. Anything without
// it is a live channel and is never connected through `channels`.
import type { AdapterDescriptor, ChannelKind, ScopeStorage } from '@cardea/conversation';
import type { AgentPeers } from '../contracts/agent-peers.js';
import type { ChannelIdentity } from '../contracts/contact.js';
import type { KeptDraft, KeptMail } from '../contracts/outgoing.js';
import type { TextChannelLimits } from './text/limits.js';
import type { TextAudience, TextRunnerDeps } from './text/runner.js';

/** A descriptor of a text channel: one that `channels.connect` may connect. */
export type MessageChannelDescriptor<C extends string = string> = AdapterDescriptor<C> & {
  readonly channelKind: 'message';
  /**
   * How an account on the platform is named, so an operator can link one by hand
   * (`contacts.identities.link`): the kind of the adapter's parts, and the platform's spelling of an account id. Without it
   * the accounts of this channel cannot be named in a command.
   */
  readonly identity?: ChannelIdentity;
};

/** How `descriptor` names an account, when it is a text channel that says so. */
export function channelIdentityOf(descriptor: AdapterDescriptor<string> | undefined): ChannelIdentity | undefined {
  if (descriptor === undefined || channelKindOf(descriptor) !== 'message') return undefined;
  return (descriptor as MessageChannelDescriptor).identity;
}

/** The kind of channel `descriptor` creates; `live` unless it says `message`. */
export function channelKindOf(descriptor: AdapterDescriptor<string>): ChannelKind {
  return (descriptor as { channelKind?: unknown }).channelKind === 'message' ? 'message' : 'live';
}

/** True when `descriptor` is of the channel capability at all. */
export function isChannel(descriptor: AdapterDescriptor<string>): boolean {
  return descriptor.capability === 'channel';
}

/**
 * What a text channel is created with besides its scope and settings: the values `runTextChannel`
 * takes (channels plan 4.1). A descriptor's `create` hands it on: `runTextChannel(parts, context)`.
 * `src/core/connected-channels.ts` passes it as the third argument of `create`, which the engine's
 * descriptor type leaves out, so a descriptor that ignores it still fits.
 */
/** A text about to leave on a mail channel, with whom it goes to (PANT-2940). */
export interface OutboundDraft {
  /** The session the reply belongs to; refusals are published on it. */
  sessionId: string;
  /** All of its text, as it will be sent. */
  text: string;
  /** Every recipient; only the sender of the message answered can carry its authentication. */
  recipients: readonly import('../policy/identity.js').RecipientIdentity[];
}

export interface ChannelContext
  extends Pick<
    TextRunnerDeps,
    'salt' | 'clock' | 'events' | 'pairing' | 'repliesHold' | 'onHoldReply' | 'taken' | 'record' | 'gate'
  > {
  /** Who the channel serves, read live from settings: a change applies to the next message. */
  stayOut?(person: string, thread: string): Promise<boolean>;
  /**
   * The internal assistant's private replies on Slack (s18-operator-replies): true when a message was the verified
   * operator's reply in the verified DM, which the conversation then never answers.
   */
  operatorReply?(message: import('../adapters/channel/chat-sdk/types.js').SlackOperatorMessage): Promise<boolean>;
  mailbox?: {
    /**
     * `kept`: the draft was not written into the mailbox, and Cardea keeps it. `to`: the address it is for, which the
     * check before sending goes by; what is shown with the draft has to find the same person.
     */
    hold(
      draft: import('./text/runner.js').HeldReplyDraft & { kept?: KeptMail | undefined; to?: string | undefined },
    ): Promise<string>;
    automatic?(
      id: string,
      send: (expected: string, stillAllowed: () => Promise<boolean>) => Promise<{ text: string }>,
    ): Promise<boolean>;
    /** `at`: when it was sent, where the mailbox says so. `mail`: the id of the sent mail there. */
    finish(id: string, sent: boolean, text?: string, at?: Date, mail?: string): Promise<void>;
    /** Whether it still waits for somebody (or is being sent). */
    waits(id: string): Promise<boolean>;
    /** A draft Cardea keeps itself, with the operator's edits; undefined for one in the mailbox. */
    kept(id: string): Promise<KeptDraft | undefined>;
    /** A draft of the mailbox becomes one Cardea keeps, with the reason; false when it no longer waits. */
    keep(id: string, mail: KeptMail, reason: string): Promise<boolean>;
    /** The other way round: it lies in the mailbox now, in this thread. */
    placed(id: string, thread: string, note: string, seen?: string): Promise<void>;
    /** A mail that started a thread went out: this is the thread. */
    started(id: string, thread: string): Promise<void>;
    /** The contact it was held for; undefined when it no longer waits. */
    contact(id: string): Promise<string | undefined>;
    /** The mark its yes came with, for a draft of the mailbox. */
    yes(id: string): Promise<string | undefined>;
    /** Why it should be looked at, shown with the reply. */
    remark(id: string, reason: string): Promise<void>;
  };
  /** Tells the operator something in words of ours. */
  tell?(text: string): Promise<void> | void;
  /** Who answers each thread of this connection (PANT-2937), for a mail channel. */
  threads?: import('../threads/owners.js').ThreadOwners;
  /** Inbound triage for a mail channel (PANT-2985): every message is routed before anything is drafted. */
  triage?: import('../triage/mail.js').MailTriage;
  /** Lets a dispatch note a reply to a thread it started (PANT-2939), for a mail channel. */
  dispatch?: { inbound(event: { thread: string; ref: string; scam: boolean }): Promise<void> };
  /**
   * Files the one-page summary a heard-out seller or would-be partner mailed (PANT-3540), for a mail channel:
   * told each arriving message's sender and text, it files the page onto their record or does nothing.
   */
  onePager?: { inbound(mail: { sender: string; text: string }): Promise<void> };
  /** The connection's account label (PANT-2937); absent for the adapter's default account. */
  account?: string;
  /**
   * What the connection may do now (PANT-2940, D88): its stored mode, held at observe-only while it
   * serves the operator only or the receptionist may not respond. Read live, like the audience.
   */
  autonomy?(): import('./autonomy.js').Autonomy;
  /**
   * The check every outgoing mail passes before Cardea sends it (PANT-2940): the calendar policy's
   * leak guard (PANT-2938) for the recipients' tier. False: refused, and nothing may be sent.
   */
  outbound?(draft: OutboundDraft): Promise<boolean>;
  audience(): TextAudience;
  /** The `text` limits as stored now, each value or its default. */
  limits(): TextChannelLimits;
  /** The contact a platform alias belongs to: the one it is linked to, or itself. */
  resolveContact(aliasId: string): string | Promise<string>;
  /** Receives a failure the runner kept going past; never anything a party wrote. */
  onError(error: unknown): void;
  /** The other agents that may talk to this receptionist, for a channel agents use. */
  peers?: AgentPeers;
  /** The address the public listener is reached at from outside, as stored now; undefined without one. */
  publicAddress?(): Promise<string | undefined>;
}

type ChannelSaltResolver = (storage: ScopeStorage) => Promise<string | undefined>;
let channelSaltResolver: ChannelSaltResolver | undefined;

/** Registers the host bridge that resolves the install contact salt from a ScopeStorage (called by `store/storage.ts`). */
export function registerChannelSaltResolver(resolver: ChannelSaltResolver): void {
  channelSaltResolver = resolver;
}

/** Returns the install contact salt for `storage` when backed by a real store, otherwise `fallback`. */
export async function resolveChannelSalt(storage: ScopeStorage | undefined, fallback: string): Promise<string> {
  if (storage !== undefined && channelSaltResolver !== undefined) {
    const resolved = await channelSaltResolver(storage);
    if (resolved !== undefined) return resolved;
  }
  return fallback;
}
