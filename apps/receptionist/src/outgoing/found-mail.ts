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

/** The newest mails with one address, however they got into the mailbox. Throws when it cannot say. */
export type MailSearch = (address: string, signal: AbortSignal) => Promise<readonly FoundMail[]>;
