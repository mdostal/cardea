// The permit itself (s46-gate, D179). `mintPermit` is for the gate (a source test keeps it there); a sending function
// calls `handOver` with what it is about to send, and sends only when that returns.
import type { Handing, SendPermit } from '../contracts/outgoing.js';
import { NotSentError } from '../contracts/send-approvals.js';

interface Terms extends Handing {
  /** The gate's last look, and the note that the service is called now. */
  hand(): Promise<void>;
}

const made = new WeakMap<object, { terms: Terms; used: boolean }>();

export function mintPermit(terms: Terms): SendPermit {
  const permit = Object.freeze({}) as SendPermit;
  made.set(permit, { terms, used: false });
  return permit;
}

const list = (of: readonly string[] | undefined) => JSON.stringify([...(of ?? [])].map((a) => a.toLowerCase()).sort());

/** Spends a permit on exactly this message; throws, before anything left, when it is not for it. */
export async function handOver(permit: SendPermit | undefined, what: Handing): Promise<void> {
  const known = typeof permit === 'object' && permit !== null ? made.get(permit) : undefined;
  if (known === undefined)
    throw new NotSentError('Nothing was sent: the message did not pass the check before sending.');
  if (known.used) throw new NotSentError('Nothing was sent: this permission to send was used already.');
  const { terms } = known;
  if (terms.thread !== what.thread || terms.text !== what.text || list(terms.recipients) !== list(what.recipients))
    throw new NotSentError('Nothing was sent: the permission to send is for another message.');
  known.used = true;
  await terms.hand();
}

/** For a mail to the mailbox's own address (the daily brief to the operator), its draft and its send: nobody outside. */
export const ownMailboxPermits = (own: string, text: string): { draft: SendPermit; send: SendPermit } => {
  const hand = async () => {};
  return {
    draft: mintPermit({ thread: '', text, hand }),
    send: mintPermit({ thread: '', text, recipients: [own], hand }),
  };
};

/** What a calendar service is asked to do, as a permit is bound to it. */
export const calendarText = (act: 'book' | 'move' | 'cancel' | 'link', of: unknown): string =>
  `${act} ${JSON.stringify(of)}`;
