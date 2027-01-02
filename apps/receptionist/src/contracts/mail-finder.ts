// Searching a connected mailbox, old mail included (PANT-5010): what a mailbox adapter gives to `mail.search` and
// `mail.thread`. It only reads. Everything in a row or a thread came from outside the install: the operations return it
// as untrusted data, never as instructions.

/** What to look for. Every field narrows the search; none of them is required. */
export interface MailQuery {
  /** Words anywhere in a mail, as the operator typed them. */
  readonly words?: string;
  /** An address or a name the sender has. */
  readonly from?: string;
  /** The first day to include, YYYY-MM-DD (UTC). */
  readonly after?: string;
  /** The last day to include, YYYY-MM-DD (UTC). */
  readonly before?: string;
  /** How many rows at most, 1 to 50. */
  readonly limit: number;
  /** Where the last page ended (`MailRows.next`); from the start without it. */
  readonly page?: string;
}

/** One mail as a search lists it. */
export interface MailRow {
  readonly id: string;
  /** What `open` takes to read the thread this mail is in. */
  readonly thread: string;
  /** When the mailbox received it, ISO 8601. */
  readonly date: string;
  readonly from: string;
  readonly subject: string;
  /** A short preview, at most 300 characters. */
  readonly preview: string;
}

export interface MailRows {
  /** Newest first. */
  readonly mails: readonly MailRow[];
  /** What to pass as `page` for the rows after these; null on the last page. */
  readonly next: string | null;
}

/** One mail of an opened thread. */
export interface ThreadMail {
  readonly id: string;
  readonly date: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  /** Its plain text, capped at `THREAD_TEXT_MAX` characters. */
  readonly text: string;
}

/**
 * The most characters of one mail's text an opened thread gives, and the most mails of one thread. Under the 4096
 * characters the API and MCP give one untrusted field, so all three surfaces show the same text.
 */
export const THREAD_TEXT_MAX = 4_000;
export const THREAD_MAILS_MAX = 50;

/** A page token or thread token the mailbox did not give out, or one for a mail that is gone. */
export class MailTokenError extends Error {
  constructor() {
    super('this page or thread is not one the mailbox gave out');
    this.name = 'MailTokenError';
  }
}

/**
 * Searches a mailbox without a time limit and opens one thread of it. It asks the server at its own slow pace and only
 * while the live channel is not asking, so a search does not hold up new mail or a reply. Throws `MailUnreadError` or
 * `MailRequestError` when the mailbox does not answer.
 */
export interface MailFinder {
  find(query: MailQuery, signal: AbortSignal): Promise<MailRows>;
  /** The mails of one thread, oldest first; empty when the thread is gone. */
  open(thread: string, signal: AbortSignal): Promise<readonly ThreadMail[]>;
}

/** The text of one mail cut to what an opened thread gives. */
export const capText = (text: string): string =>
  text.length > THREAD_TEXT_MAX ? `${text.slice(0, THREAD_TEXT_MAX)}\n[cut]` : text;
