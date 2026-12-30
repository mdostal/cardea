// What a mailbox adapter gives to the check before sending: nothing here opens a store, so that the adapter needs
// none of them.
/** One mail between the mailbox and an address, as a search gives it. */
export interface FoundMail {
  readonly id: string;
  readonly thread: string;
  readonly at: string;
  /** Sent from this mailbox; otherwise the person wrote it. */
  readonly left: boolean;
  readonly words: string;
}

/**
 * What a search says it left out, beside mail it could not tell apart: folders it did not get to, and other spellings of
 * an address that this server cannot be asked for. A folder that would not open is named (`folderGap`).
 */
export type MailGap = 'folders' | 'spelling' | `folder:${string}`;
const FOLDER = 'folder:';
/** Without a space in it: gaps are kept in one row, side by side. */
export const folderGap = (name: string): MailGap =>
  `${FOLDER}${encodeURIComponent([...name.replace(/[\p{Cc}\p{Cs}]/gu, '')].slice(0, 100).join(''))}`;
export const gapFolder = (gap: string): string | undefined =>
  gap.startsWith(FOLDER) ? decodeURIComponent(gap.slice(FOLDER.length)) : undefined;

/** Why a mailbox could not be read, where it said so. */
export type MailTrouble = 'sign_in' | 'connections' | 'folder';
export class MailUnreadError extends Error {
  constructor(
    readonly trouble: MailTrouble,
    /** The name of the folder that is not there, as the operator set it. */
    readonly folder?: string,
    cause?: unknown,
  ) {
    super(`the mailbox could not be read: ${trouble}`, cause === undefined ? undefined : { cause });
    this.name = 'MailUnreadError';
  }
}

export interface MailFound {
  readonly gaps?: readonly MailGap[];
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
