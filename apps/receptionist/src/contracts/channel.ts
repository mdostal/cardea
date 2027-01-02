// Channel contracts (s1-contracts, D30, D32): one adapter capability, two
// kinds. A channel turns its sessions into engine turns through the
// `ConversationHost`; identity is the contact, never the channel session.

import type {
  ChannelTraits,
  ContactRef,
  ConversationOutcome,
  ExchangedLine,
  GuardVerdict,
  RealtimeGovernor,
  ThoughtRecord,
  Turn,
  TurnHandler,
} from '@cardea/conversation';
import type { PhoneEnds } from './caller-number.js';
import type { ContactIdKind } from './contact.js';
import type { CallOutcome } from './outcome.js';
import type { SendPermit } from './outgoing.js';
import type { InboundRoute, RecipientIdentity } from './recipient.js';

/**
 * An assistant being made on the Customize page and not saved yet (PANT-3532): who answers a practice
 * conversation in place of the stored assistant. Operator text within the caps of a stored one.
 */
export interface TriedAssistant {
  name: string;
  tone?: string;
  bio?: string;
  /** A library character it wears, or none. */
  character: string | null;
  voice?: { provider?: string; model?: string; voice?: string; instructions?: string };
}

/**
 * What the phone network said about the calling number (STIR/SHAKEN, PANT-3622): `verified` (full
 * attestation, the only one that makes the caller `carrier_attested`), `not_verified` (a lower or failed
 * attestation: the number could be spoofed) or `unchecked` (the carrier sent no result, or one Cardea does
 * not know). Not verified alone never refuses a caller: many honest calls are not verified.
 */
export const NUMBER_CHECKS = ['verified', 'not_verified', 'unchecked'] as const;
export type NumberCheck = (typeof NUMBER_CHECKS)[number];

/** Starts one engine conversation for a channel session. */
export interface ConversationHost {
  begin(init: {
    channelSessionRef: string;
    contact: ContactRef;
    mode?: 'screen' | 'message_only';
    /**
     * What this caller stated earlier on the same call, before a put-through nobody took (PANT-3738): untrusted, and
     * kept only under the receptionist's own question ids, so they are not asked again.
     */
    stated?: Readonly<Record<string, string>>;
    /** The first line as the channel says it itself, in place of the conversation's own opening (PANT-4151). */
    opened?: string | undefined;
    /**
     * The channel keeps each line of its opening itself, as it says it (PANT-4927): a meeting's welcome waits for the
     * room and says other words. Nothing is kept of the opening when the conversation begins.
     */
    saysOpening?: boolean;
    /**
     * The number the call came from, null when it is withheld (PANT-4152): kept with a message when the caller says
     * that this is the number to call, and then said back to them. Code does both; the model is never told it.
     */
    callingFrom?: string | null | undefined;
    /** Who the replies go to, as the channel verified them (a mail From with its DMARC result); absent: unknown. */
    identity?: RecipientIdentity;
    /** How inbound triage routed the message the session opened on (PANT-2985); absent on a call. */
    inbound?: InboundRoute;
    /**
     * Who vouched for the contact when the channel did not: `terminal` when the operator vouched for a typed
     * caller with `cardea talk --vouched` (PANT-3005). Absent when the assurance is the channel's own.
     */
    vouchedBy?: 'terminal';
    /**
     * How the phone network checked the calling number (PANT-3622), read by a phone channel from a request
     * whose signature it checked; absent on every other channel. Shown to the operator only.
     */
    numberCheck?: NumberCheck;
    /**
     * The name the calling number is listed under (CNAM, PANT-3641), from a signature-checked carrier request on
     * a number with the lookup on. Outside text for the operator's view only: never proof of who is calling,
     * never given to the conversation and never said to the caller.
     */
    listedName?: string;
    /**
     * The number that called and the one it dialled (PANT-3747, D157), from a phone channel. For the operator's
     * record only: never given to the conversation, never in an event or a log and never said.
     */
    ends?: PhoneEnds;
    /**
     * Holds the setup interview of this name in place of a call (S16-09, D105): set by the operator who starts
     * the conversation, never from what anybody says.
     */
    intake?: string;
    /** Answers as this unsaved assistant (PANT-3532); only the operator's own practice talk sets it. */
    trying?: TriedAssistant;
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
  /** `nobodySpoke`: not one turn was heard, so whatever the engine decided, there is no message to keep. */
  | { by: 'engine'; nobodySpoke?: true }
  | { by: 'caller_hung_up' }
  | { by: 'forward_result'; result: ForwardResult; messageAfter?: MessageAfterForward }
  /** Something of ours broke (listening, speaking, the model), and the call ended for it, not for the caller (PANT-4160). */
  | { by: 'our_failure' }
  /** The operator ended the call (ui-takeover-ops). */
  | { by: 'operator_ended' };

/**
 * One running conversation as a channel drives it. `handler` takes each turn;
 * `tick` is polled for silence and duration limits; `signal` aborts when the
 * conversation ends from either side.
 */
export interface LiveConversation {
  /** The host's actual pick for this call, including mixed roles. */
  readonly answeringAssistant?: string;
  /** For offline measurements only. Never await background work on a caller's turn. */
  settledThoughts?(): Promise<readonly ThoughtRecord[]>;
  readonly sessionId: string;
  readonly handler: TurnHandler;
  readonly signal: AbortSignal;
  tick(): GuardVerdict | undefined;
  /**
   * The line to say now to a caller who went quiet (PANT-4143), once until they speak again. A voice runtime asks
   * after each `tick` that ended nothing, and says it. Optional; absent means a quiet caller only meets the limit.
   */
  quietLine?(): string | undefined;
  /**
   * Whether a line of its own may be heard now: an answer, a wait line, a goodbye. A meeting where it only listens
   * says no (PANT-4301). A way in whose runtime speaks by itself asks before each. Absent: always.
   */
  mayBeHeard?(): boolean;
  outcome(): ConversationOutcome | undefined;
  /**
   * The facts recorded so far, by key (PANT-2716): what the other party stated, untrusted. A meeting reads
   * the name from here to read it back once. Optional for hosts without an engine behind them.
   */
  facts?(): Readonly<Record<string, string>>;
  finish(how: EndHow): Promise<CallOutcome>;
  /**
   * How it really ended, once finished, when something inside knows better than the channel: a handover to a device
   * that nobody took is a put-through nobody took (PANT-4292). Undefined: as the channel said.
   */
  endedAs?(): EndHow | undefined;
  /**
   * What a caller left in a message-only conversation, for `EndHow.messageAfter` (PANT-4102): the message
   * the engine took, or, when they said it and hung up before it was taken, what they stated and their own
   * words. Undefined when a time was held, or when they left nothing to pass on. Untrusted caller text.
   */
  messageLeft?(): MessageAfterForward | undefined;
  /**
   * What the caller was saying, or had said without it becoming a turn, when the call ended (PANT-4295). A voice
   * runtime tells it before it reports the end: it is kept in the record of the call and never answered.
   */
  lastWords?(text: string): void;
  /**
   * The channel is done with a conversation it will never `finish`, because the call's one outcome
   * is another conversation's (the message-only one after a failed forward). Nothing is recorded;
   * whoever follows the session live is told it is over, and how. Optional, idempotent.
   */
  discard?(how?: EndHow): void;
  /**
   * The caller spoke over the last reply and heard only `heardText` of it
   * (s1-carrier-speech-runtime). The next model call's history keeps the heard
   * part, not the whole reply. Optional until the engine turn loop provides it.
   */
  noteInterrupted?(heardText: string): void;
  /**
   * A fixed notice for the model with the next turn only, for example that the call is closing (PANT-3283).
   * Code's own words. Optional outside data travels separately as memory.
   */
  noteForModel?(notice: string, data?: string): void;
  /**
   * Somebody else is present or joined (a meeting participant): a passphrase unlock re-locks, and is
   * not offered again in this session (D94). Returns the re-lock announcement when it was unlocked.
   */
  noteOutsideParty?(): string | undefined;
  /**
   * Somebody is speaking right now, the receptionist or the caller, so the silence limit counts from
   * here. A runtime that speaks calls it for as long as either side does. Optional for hosts
   * without an engine behind them.
   */
  noteActivity?(): void;
  /**
   * The caller went quiet and these are the words heard so far, while the end of the turn is still being
   * decided (PANT-3435). Only the model is asked; its answer is used when the final turn has the same
   * words and dropped otherwise. Nothing is done or said before the turn is final. Absent or off: no-op.
   */
  anticipate?(turn: Turn): void;
  /**
   * `cb` is told of the first sentence of a reply while the model still writes the rest (PANT-4120), so that a voice can
   * start making it. Nothing has checked it: it is never played before a reply that begins with the same words arrives.
   */
  onWordsAhead?(cb: (words: string) => void): void;
  /**
   * Until when the other party asked it to wait (PANT-3398, a setup interview's "I will be right back"):
   * the channel does not count silence before then, nor leave a meeting for it. Undefined when it is not
   * waiting. Optional; absent means it never waits.
   */
  waitingUntil?(): number | undefined;
  /** How long a turn may run before a runtime says its wait line; the runtime's own time when absent. */
  readonly waitLineAfterMs?: number;
  /**
   * The caller's name and reason as the conversation kept them so far (s11-one-phone): untrusted
   * data, spoken in the operator's whisper and nowhere else. Optional; absent means none known.
   */
  callerStated?(): { name?: string; company?: string; reason?: string };
  /**
   * Who the meeting service says is speaking in the next turn (j3-meeting-screening): the platform's own
   * text, kept with the transcript for the operator. It is not part of the turn, so no model sees it.
   */
  noteSpeaker?(label: string, saidAt?: number): void;
  /**
   * Keeps a line exchanged while a person answers instead of the model (ui-takeover-ops). The
   * duration and DTMF limits still count the caller's, and outside `hold` the turn limits and the
   * monitor do too; a verdict that ended the conversation is returned. Optional for hosts without an engine behind them.
   */
  noteExchange?(line: ExchangedLine): GuardVerdict | undefined;
  /** Something the model would say though nobody asked it (PANT-4528), or undefined; see the engine's `aside`. */
  aside?(turn: Turn, notice: string, signal: AbortSignal): Promise<string | undefined>;
  /**
   * What may be kept of a line now, before anything answers it (s46-record): the words as the transcript keeps
   * them, or undefined while nothing is kept. Optional; absent means no words are kept.
   */
  keptWords?(line: ExchangedLine): string | undefined;
  /**
   * A person holds the conversation (`true`) or the model answers again (`false`): the engine's
   * silence and turn limits do not apply while a person answers; the duration limit does. Optional
   * for hosts without an engine behind them.
   */
  hold?(held: boolean): void;
  /**
   * When the call-length limit (`maxDurationMs`) ends the conversation, in milliseconds on the
   * engine's clock (PANT-3304). The operator holding the call is warned ahead of it. Optional for
   * hosts without an engine behind them.
   */
  endsAt?(): number;
  /**
   * What the engine counted so far (PANT-2889): the model's tokens in and out, and the characters of
   * the operator's lines (they reach the engine, not the event decorator, during a takeover). Facts
   * only, for the conversation's usage record. Optional for hosts without an engine behind them.
   */
  usage?(): { inputTokens: number; outputTokens: number; operatorChars: number };
  /**
   * The receptionist's first line for this session (the greeting, or the
   * message-only line), which the channel shows or speaks before the first
   * turn (s1-console-channel). Optional for hosts that do not set one.
   */
  readonly openingLine?: string;
  /**
   * The goodbye a runtime says in place of `NEVER_SILENT_LINES.farewell` (PANT-3754): a meeting's, which thanks
   * nobody for calling. Absent: that one.
   */
  readonly farewell?: string;
  /**
   * The engine's realtime governor for this session (PANT-2920), for a runtime with
   * `speechToSpeech`: the second way into the engine, beside `handler`, for a model that hears and
   * speaks itself. Absent, a speech-to-speech runtime refuses the session. A runtime drives one or
   * the other, never both.
   */
  readonly realtime?: RealtimeGovernor;
}

/** What every channel adapter has: its traits, a run loop over the host, and disposal. */
export interface ChannelAdapterBase {
  readonly traits: ChannelTraits;
  run(host: ConversationHost, signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * A channel of kind `message` as whatever starts it sees it: a run loop over the host and an
 * optional `send` for the operator's takeover. The local talk channel (ui-talk-page) is one; a
 * text platform is a `MessageChannelAdapter`, which adds the parts below.
 */
export interface MessageKindChannel extends ChannelAdapterBase {
  readonly traits: ChannelTraits & { kind: 'message' };
  /** Shows a line on a live session now, outside a model turn (ui-takeover-ops). Rejects when the session is not live. */
  send?(sessionId: string, text: string): Promise<void>;
}

/**
 * The version of the message contract: everything from `ThreadRef` to `MessageChannelAdapter`. It is frozen
 * (D24): Slack, Telegram, Discord and the agent channel were built against it and pass one suite. A change is
 * a decision. It changes `test/contracts/frozen/message-channel.txt`, and this number when an adapter written
 * against the old one would no longer fit.
 */
export const MESSAGE_CHANNEL_CONTRACT = 2;

/** A conversation place on a text platform (a direct message or a thread). Opaque to the runner apart from its id. */
export interface ThreadRef {
  readonly id: string;
}

/**
 * Who wrote a message. Opaque to the runner apart from its id, the platform's own account id.
 * `displayName` is the platform's label for the person: untrusted data, never identity, never in the rules.
 */
export interface ExternalAuthor {
  readonly id: string;
  readonly displayName?: string;
}

/** One authentication result as the receiving mail server recorded it; anything else reads `unknown`. */
export type MailAuthResult =
  'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'temperror' | 'permerror' | 'policy' | 'unknown';

/**
 * What a mail channel adds to an inbound message (PANT-2937, plan G31): optional and additive, so no
 * other adapter changes. Every string is the sender's or their servers', untrusted data, never an
 * instruction. `headers` holds a fixed selection, lower-case names. `auth` is read only from the
 * receiving server's own Authentication-Results header; absent when there was none.
 */
export interface InboundMail {
  readonly subject: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly auth?: {
    readonly spf: MailAuthResult;
    readonly dkim: MailAuthResult;
    readonly dmarc: MailAuthResult;
    readonly domain?: string;
  };
}

/**
 * What a text platform reports. `text` is the other party's, untrusted. `direct` is a conversation
 * with the receptionist alone; outside one, `mention` says the receptionist was addressed.
 * `attachments` is a count: the contract has no way to fetch a file. `mail` is a mail channel's subject,
 * headers and authentication results. `edited` and `deleted` carry
 * no text; an edit's new text arrives as a `message` with the same `messageRef`, which replaces the
 * message while it is unanswered and changes nothing once it was answered. `left` says the author is
 * done with the conversation: its session ends now and is recorded, as when a caller hangs up.
 */
export type InboundEvent =
  | {
      type: 'message';
      thread: ThreadRef;
      author: ExternalAuthor;
      text: string;
      messageRef: string;
      direct: boolean;
      mention?: boolean;
      attachments: number;
      mail?: InboundMail;
    }
  | { type: 'edited'; thread: ThreadRef; messageRef: string }
  | { type: 'deleted'; thread: ThreadRef; messageRef: string }
  | { type: 'left'; thread: ThreadRef; author: ExternalAuthor };

/** Where an adapter hands each inbound event; resolves once the runner has taken it. */
export type InboundSink = (event: InboundEvent) => Promise<void>;

/**
 * What platform code writes for a text channel (c4-channel-message-contract, plan section 4.1).
 * An adapter only translates: it drops its own and automated messages, reports the rest, and
 * delivers what it is given. It never sees the conversation host; `runTextChannel`
 * (`src/channels/text/runner.ts`) adds the one `run` and keeps every session rule.
 */
export interface MessageChannelParts {
  /** `text`, and any of `threads`, `edits`, `progress`. */
  readonly traits: ChannelTraits & { kind: 'message' };
  /** How the platform identifies an author: constant for the adapter, never read from a message. */
  readonly identity: {
    readonly kind: ContactIdKind;
    readonly assurance: 'claimed' | 'carrier_attested';
    /** Whether the account is a person's, who may link it to their phone by a code; false for an agent. */
    readonly selfPairing: boolean;
  };
  /** The platform's own cap on one message. */
  readonly limits: { readonly maxTextLength: number };
  /** Reports inbound events to `sink` until `signal` aborts or the adapter is disposed. */
  listen(sink: InboundSink, signal: AbortSignal): Promise<void>;
  /**
   * Posts one message, already past the output guard, to a thread. `inReplyTo` is the reference of the
   * message it answers; absent for a line nobody asked for (the operator's, or a limit that ended the
   * session between two messages). It spends `permit` with `handOver` right before the platform is called,
   * and posts nothing when that throws.
   */
  deliver(to: ThreadRef, text: string, permit: SendPermit, inReplyTo?: string): Promise<{ messageRef: string }>;
  /**
   * The runner is finished with a message: everything it answers was delivered. `refused` is the fixed
   * line that says why it got no turn, given even when the runner did not send it again. For a platform
   * that answers a request, rather than posts to a thread.
   */
  answered?(to: ThreadRef, messageRef: string, refused?: string): void;
  /** Shows a line on a live session now, outside a model turn (ui-takeover-ops). Rejects when the session is not live. */
  send?(sessionId: string, text: string): Promise<void>;
  /** Shows or clears "is writing" on a thread; never any text. Present only with the `progress` feature. */
  progress?(to: ThreadRef, on: boolean): Promise<void>;
  /** A notice to the operator's chosen destination (plan section 4.3). */
  notify?(notice: { text: string }): Promise<void>;
  /** Stops listening and lets go of the platform. Idempotent. */
  dispose(): Promise<void>;
}

/** A text channel (kind `message`): the parts plus the runner's `run`. Platform code never writes `run`. */
export interface MessageChannelAdapter extends MessageChannelParts, MessageKindChannel {
  readonly traits: ChannelTraits & { kind: 'message' };
  send?(sessionId: string, text: string): Promise<void>;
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
  /** The first target whose id is not in `tried`: who is rung next when nobody took the call (PANT-3738). */
  after?(tried: readonly string[]): Promise<ResolvedTarget | undefined>;
}

/** What a forward attempt achieved. `simulated` is a channel with no real transfer (the console). */
export interface ForwardResult {
  targetId: string;
  mode: 'cold' | 'warm' | 'simulated';
  reached: 'yes' | 'no' | 'unknown';
  /** Who decided it; absent means the model (ui-takeover-ops). */
  by?: 'model' | 'operator';
}

/** A live channel (kind `live`): a phone call or a meeting. It alone can forward. */
export interface LiveChannelAdapter extends ChannelAdapterBase {
  readonly traits: ChannelTraits & { kind: 'live' };
  forward(sessionId: string, target: ResolvedTarget, mode: 'cold' | 'warm'): Promise<ForwardResult>;
  /**
   * The operator puts a talking call through now (ui-takeover-ops). It takes a configured target's
   * id and nothing else; the channel resolves the number itself. `speak` is said first. Resolves
   * once the carrier was told, not when somebody answered. Rejects when the session is not talking
   * or the id is not configured.
   */
  forwardNow?(sessionId: string, targetId: string, opts?: { speak?: string }): Promise<void>;
}
