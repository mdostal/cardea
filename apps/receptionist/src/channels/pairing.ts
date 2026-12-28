// What a channel sees of linking a chat account to a phone (channels plan 4.4): the two words a text
// channel hands on, and the keyed code a call does. Both are handed in by whoever composes the channel;
// the codes, the links and their limits are in `knowledge/pairing.ts`, which no channel imports (M5.21).

/** What the text session runner asks when a person writes one of the two words. */
export interface TextPairing {
  /** The line that answers `link`; undefined when the word is ordinary conversation. `tell` reaches the person later. */
  link(
    identity: { aliasId: string; kind: string; attested: boolean },
    tell: (line: string) => Promise<void>,
  ): Promise<string | undefined>;
  /** The line that answers `unlink`; undefined unless a pairing made the link, also with the setting off. */
  unlink(aliasId: string): Promise<string | undefined>;
}

export type RedeemResult = { ok: true; aliasId: string } | { ok: false; why: 'wrong' | 'too_many' | 'paused' };

/** What the keypad filter of a call asks. */
export interface PhonePairing {
  /** Whether a star begins a code now: pairing is on, and somebody asked for a code in the last day. */
  active(): Promise<boolean>;
  /** Spends a code. The link is not made yet. */
  redeem(contactId: string, code: string): Promise<RedeemResult>;
  /** Makes the link of a spent code, after the keyed confirmation. False when it can no longer be made. */
  confirm(aliasId: string, contactId: string): Promise<boolean>;
}

export interface Pairing {
  readonly text: TextPairing;
  readonly phone: PhonePairing;
  /** The contact an id belongs to; the id itself when it is not linked, or when that cannot be read. */
  resolveContact(contactId: string): Promise<string>;
}
