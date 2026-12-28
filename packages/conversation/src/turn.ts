// Channel, turn and reply types (D30, D32). One agent on every channel:
// identity is keyed on the contact, never on a channel session.

export type ChannelKind = 'message' | 'live';
/** `edits` and `progress` (c4-channel-message-contract): a text channel reports edits, or shows that a reply is being written. */
export type ChannelFeature = 'text' | 'audio' | 'dtmf' | 'threads' | 'can_join_meeting' | 'edits' | 'progress';

/** What a `channel` adapter can do; the application adds it to that adapter's descriptor. */
export interface ChannelTraits {
  kind: ChannelKind;
  features: readonly ChannelFeature[];
}

/**
 * The other party. `contactId` is opaque and never a channel session id.
 * `assurance` is set by the channel adapter only, never by the model or from
 * content (B4.35).
 */
export interface ContactRef {
  readonly contactId: string;
  readonly assurance: 'claimed' | 'carrier_attested' | 'verified';
}

/**
 * Where a content part came from. Every origin is data; none of them is a rule (B4.29). `brain` is a
 * thought the engine's background model worked out (PANT-2904): model output over the other party's
 * words, so it is data like `party`, never an instruction.
 */
export type ContentOrigin = 'party' | 'tool' | 'memory' | 'system_notice' | 'brain';

/** One origin-tagged piece of content. */
export type ContentPart = (
  | { type: 'text'; text: string }
  | { type: 'audio'; frame: Uint8Array; format: string }
  | { type: 'dtmf'; digits: string }
) & { origin: ContentOrigin };

/** What the other party said in one turn. Its parts are `origin: "party"` only, so a turn cannot carry trusted text. */
export interface Turn {
  sessionId: string;
  contact: ContactRef;
  modality: 'text' | 'audio' | 'dtmf';
  parts: readonly (ContentPart & { origin: 'party' })[];
  /** How sure the transcriber is of the words, 0 to 1, when it says; a typed turn has none (PANT-3314). */
  confidence?: number;
}

export interface Reply {
  sessionId: string;
  parts: readonly ContentPart[];
}

/**
 * What the engine emits for a turn. `partial` and `interrupt` are for live
 * channels. Every event passes the OutputGuard before it reaches a Transport
 * (B4.31).
 */
export type ReplyEvent =
  | { type: 'reply'; reply: Reply }
  | { type: 'partial'; sessionId: string; parts: readonly ContentPart[] }
  | { type: 'interrupt'; sessionId: string }
  | { type: 'end'; sessionId: string; reason: string };

/** The engine is the brain, called once per turn; the signal aborts the turn. */
export type TurnHandler = (turn: Turn, signal: AbortSignal) => AsyncIterable<ReplyEvent>;
