// What a mailbox adapter gives to the check before sending: types only, so that the adapter needs none of its stores.
/** One mail between the mailbox and an address, as a search gives it. */
export interface FoundMail {
  readonly id: string;
  readonly thread: string;
  readonly at: string;
  /** Sent from this mailbox; otherwise the person wrote it. */
  readonly left: boolean;
  readonly words: string;
}

export interface MailFound {
  /** Newest first. */
  readonly mails: readonly FoundMail[];
  /** A newer one may be there that was not read: when the newest came that could not be, or in a word why. */
  readonly unclear?: string;
}

/**
 * The newest mails with one person, asked for by the spellings of one address (`spellingsOf`), however they got into
 * the mailbox. Throws when the mailbox does not answer.
 */
export type MailSearch = (spellings: readonly string[], signal: AbortSignal) => Promise<MailFound>;
