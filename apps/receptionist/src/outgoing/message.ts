// What is asked of the check in front of every message to an outside person (s46-gate): the types a channel and its
// text runner use. The check itself is in `gate.ts`, which reads the files of the whole install; an adapter must not
// reach those, so it imports this file only.
import type { SendPermit } from '../contracts/outgoing.js';
import { NotSentError } from '../contracts/send-approvals.js';
import { addressIds, type Purpose } from './record.js';

export interface OutgoingTo {
  /** The contact ids it is for; the first one names the row of the record. */
  readonly contactIds?: readonly string[];
  readonly emails?: readonly string[];
  readonly phones?: readonly string[];
  /** The mailbox's own address: it may be among `emails`, and is nobody outside. */
  readonly own?: string;
}

interface OutgoingLine {
  readonly channelId: string;
  /** The thread it goes into; empty for one that starts something. */
  readonly thread: string;
  readonly text: string;
  /** Of a mail: the dates in it are checked like those of the text, unless it only answers ("Re: "). */
  readonly subject?: string;
  readonly to: OutgoingTo;
  /** The message heard that it answers. `part` names which part of the answer an `answer` is. */
  readonly answers?: { readonly ref: string; readonly part?: string };
  /** No person said yes to this one text. */
  readonly automatic?: boolean;
  readonly sessionId?: string;
  /** The words for the record, where they may be kept. */
  readonly words?: string;
}

/**
 * Up to where the conversation had been read when it was written. One of the two is always there, so that nobody can
 * forget to say it: what came in later stops the message.
 */
type ReadUpTo =
  | {
      /** The held reply it is: judged by the message it answers. Its own row says what was sent, written by the replies. */
      readonly replyId: string;
      /** What the person who approved it had seen beyond that: the mark `replies.show` gave them. */
      readonly seen?: string;
      readonly seenAt?: undefined;
    }
  | {
      /** For a message that is no held reply: when it was decided on. */
      readonly seenAt: string;
      readonly replyId?: undefined;
      readonly seen?: undefined;
    };

/** What a running conversation, or the operator's own typing, needs none of. */
type Unread = { readonly replyId?: undefined; readonly seen?: undefined; readonly seenAt?: undefined };

export type LivePurpose = 'answer' | 'operator';
export type WrittenPurpose = Exclude<Purpose, 'draft' | 'calendar' | LivePurpose>;

export type Outgoing =
  | (OutgoingLine & Unread & { readonly purpose: 'answer'; readonly answers: { ref: string; part?: string } })
  | (OutgoingLine & Unread & { readonly purpose: 'operator' })
  | (OutgoingLine & ReadUpTo & { readonly purpose: WrittenPurpose });

/** A message as one channel gives it. */
export type ChannelOutgoing = Outgoing extends infer One
  ? One extends Outgoing
    ? Omit<One, 'channelId'>
    : never
  : never;

/** A draft somebody sends by hand later. With `replyId` it is a held one a person said yes to, having `seen` that much. */
export type DraftOutgoing = OutgoingLine & { readonly replyId?: string; readonly seen?: string };

/** Written; or not, and `note` says what is already out without an answer. */
export type Drafted<T> = { value: T; note?: undefined } | { value?: undefined; note: string };

/** A held reply whose draft lies in a mailbox, and the mark its yes came with. */
export interface HeldDraft {
  readonly to: OutgoingTo;
  readonly replyId: string;
  readonly seen?: string | undefined;
  /** Search the mailboxes again; otherwise what the last search found is taken. */
  readonly look?: boolean;
}

export interface OutgoingGate {
  /**
   * Sends one message through `deliver`, which gets the permit. Throws `StoppedError` when the check stopped it,
   * `NotSentError` when it surely did not leave, `SendUnknownError` when nobody can say.
   */
  send<T>(message: Outgoing, deliver: (permit: SendPermit) => Promise<T>): Promise<T>;
  /**
   * For a draft a person sends by hand later: written only when the record can be read and nothing of ours is out
   * without an answer. One that a person said yes to is judged like a send, and stopped with `StoppedError`.
   */
  draft<T>(message: DraftOutgoing, write: (permit: SendPermit) => Promise<T>): Promise<Drafted<T>>;
  /** What of ours is out to these people now that the draft's yes did not name, in words; undefined for nothing. */
  onTop(draft: HeldDraft): Promise<string | undefined>;
}

/** The same gate for one channel. */
export interface ChannelGate {
  send<T>(message: ChannelOutgoing, deliver: (permit: SendPermit) => Promise<T>): Promise<T>;
  draft<T>(message: Omit<DraftOutgoing, 'channelId'>, write: (permit: SendPermit) => Promise<T>): Promise<Drafted<T>>;
  onTop(draft: HeldDraft): Promise<string | undefined>;
}

/** The fixed lines that belong to the answer of one message, beside its reply. */
export const FIXED_PARTS = [
  'files',
  'closing',
  'flood',
  'unavailable',
  'operator_only',
  'mention',
  'pairing:0',
  'pairing:1',
  'pairing:2',
  'pairing:3',
] as const;

/** The name of one part of the reply to a message, counted from nought. */
export const replyPart = (n: number): string => `reply:${n}`;

/** Every id of each one it goes to; the mailbox's own address is nobody. */
export function idsOf(salt: string, to: OutgoingTo): string[][] {
  const own = to.own?.toLowerCase();
  return [
    ...(to.contactIds ?? []).map((id) => [id]),
    ...(to.emails ?? []).filter((a) => a.toLowerCase() !== own).map((email) => addressIds(salt, { email })),
    ...(to.phones ?? []).map((phone) => addressIds(salt, { phone })),
  ].filter((ids) => ids.length > 0);
}

/** Errors that say the service was never reached. */
const UNREACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
export function surelyNotSent(error: unknown): boolean {
  for (let at = error, n = 0; at instanceof Error && n < 5; at = at.cause, n++)
    if (at instanceof NotSentError || UNREACHED.has(String((at as { code?: unknown }).code))) return true;
  return false;
}
