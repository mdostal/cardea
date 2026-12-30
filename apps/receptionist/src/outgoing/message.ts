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

export interface Outgoing {
  readonly purpose: Exclude<Purpose, 'draft' | 'calendar'>;
  readonly channelId: string;
  /** The thread it goes into; empty for one that starts something. */
  readonly thread: string;
  readonly text: string;
  readonly to: OutgoingTo;
  /** The held reply it is: its own row then says what was sent, and is written by the replies. */
  readonly replyId?: string;
  /** The message heard that it answers. `part` names which part of the answer an `answer` is. */
  readonly answers?: { readonly ref: string; readonly part?: string };
  /** No person said yes to this one text. */
  readonly automatic?: boolean;
  /** When the person who approved it last saw the conversation. */
  readonly seenAt?: string;
  readonly sessionId?: string;
  /** The words for the record, where they may be kept. */
  readonly words?: string;
}

export interface OutgoingGate {
  /**
   * Sends one message through `deliver`, which gets the permit. Throws `StoppedError` when the check stopped it,
   * `NotSentError` when it surely did not leave, `SendUnknownError` when nobody can say.
   */
  send<T>(message: Outgoing, deliver: (permit: SendPermit) => Promise<T>): Promise<T>;
  /**
   * For a draft a person sends by hand later: written only when the record can be read. `note` says what already is
   * out without an answer.
   */
  draft<T>(
    message: Omit<Outgoing, 'purpose'>,
    write: (permit: SendPermit) => Promise<T>,
  ): Promise<{ value: T; note?: string }>;
}

/** The same gate for one channel. */
export interface ChannelGate {
  send<T>(message: Omit<Outgoing, 'channelId'>, deliver: (permit: SendPermit) => Promise<T>): Promise<T>;
  draft<T>(
    message: Omit<Outgoing, 'purpose' | 'channelId'>,
    write: (permit: SendPermit) => Promise<T>,
  ): Promise<{ value: T; note?: string }>;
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
