// Sends whose end nobody knows (s46-gate, D181): they count as sent. At a start this sorts out what a crash left
// behind; later the operator says whether one went out.
import { newOpaqueId } from '../log/audit.js';
import { forgetReview, setReview } from '../replies/review-store.js';
import { markHeldReplySent, releaseHeldReplyClaim } from '../replies/store.js';
import { tidyFinished, tidyReply } from '../replies/tidy.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { clearMail } from './mailboxes.js';
import { knownIn } from './person.js';
import { recordLeft } from './record.js';
import type { OutgoingSend, OutgoingSends } from './sends.js';

const CUT_OFF = 'Not sent: Cardea stopped before it went out. Approve it again to send it.';
const SAID_NOT_SENT = 'You said it did not go out. Approve it again to send it.';
const DAY_MS = 24 * 60 * 60_000;

type InstallStore = NonNullable<ReceptionistStore['install']>;

/**
 * At a start, before any channel runs: what was handed over counts as sent, what was not is free again, and a held
 * reply left half way says which of the two it is.
 */
export async function recoverSends(
  home: HomePath,
  outgoing: OutgoingSends,
  slugs: readonly Slug[],
  now: () => number,
  warn: (slug: Slug, error: unknown) => void,
): Promise<void> {
  await outgoing.recover(now());
  for (const slug of slugs) {
    try {
      const file = await openReceptionistFile(home, slug);
      try {
        // A look belongs to the run that made it, and its mailbox may be gone by now.
        await clearMail(file.store);
        await finishCut(file.store, outgoing, now);
        const salt = await ensureContactSalt(file.store);
        await tidyFinished(file.store, salt);
        // Read now, so that the first answer of the day does not wait for it.
        await knownIn({ receptionistId: file.store.receptionistId, db: file.store }, salt);
      } finally {
        await file.close();
      }
    } catch (error) {
      warn(slug, error);
    }
  }
}

interface Cut {
  id: string;
  state: 'held' | 'sending';
  text: string;
  channel: string;
  contact: string;
  /** What had been heard when it was written; null for one from before the check in front of every send. */
  seq: number | null;
  reviewed: number;
  at: string;
}

/**
 * The replies a stop left half way. One approved in Human Review is freed here too, since nothing else would: its
 * approval is used up, so one that did not go out is asked for again. That service is not told what became of the
 * first approval.
 */
async function finishCut(store: ReceptionistStore, outgoing: OutgoingSends, now: () => number): Promise<void> {
  const cut = await store.all<Cut>(
    `select id, state, coalesce(edited_text, draft_text) as text, channel_id as channel, contact_id as contact,
            record_seq as seq, coalesce(review_state, '') = 'used' as reviewed, updated_at as at
       from held_replies where state = 'sending' or (state = 'held' and review_state = 'used')`,
  );
  for (const reply of cut) {
    const { id } = reply;
    let send = await outgoing.ofMessage(store.receptionistId, id);
    if (send === undefined && reply.state === 'sending' && reply.seq === null) {
      // Taken for sending by a version that kept no list of sends: it may have gone out.
      send = {
        sendId: `snd_${newOpaqueId()}`,
        receptionistId: store.receptionistId,
        channelId: reply.channel,
        purpose: 'reply',
        messageRef: id,
        state: 'unknown',
        at: reply.at,
      };
      await outgoing.adopt({ ...send, people: [reply.contact] });
    }
    if (send === undefined) {
      if (reply.state === 'sending') await releaseHeldReplyClaim(store, id, new Date(now()), CUT_OFF);
      else
        await store.run('update held_replies set stop_reason = ?, updated_at = ? where id = ?', [
          CUT_OFF,
          new Date(now()).toISOString(),
          id,
        ]);
      if (Number(reply.reviewed) === 1) await forgetReview(store, id);
      continue;
    }
    const unknown = send.state === 'unknown';
    await markHeldReplySent(store, id, reply.text, new Date(send.at), { unknown });
    if (Number(reply.reviewed) === 1)
      await setReview(store, id, { state: 'done', outcome: unknown ? 'unknown' : 'sent', now: new Date(now()) });
  }
}

const installOf = (store: ReceptionistStore): InstallStore => {
  if (store.install === undefined) throw new Error('This receptionist file was opened without its install.');
  return store.install;
};

export const unknownSends = (store: ReceptionistStore, now = Date.now()): Promise<OutgoingSend[]> =>
  installOf(store).outgoing.unknown(store.receptionistId, now);

/** The operator says whether it went out. False: there is no such send whose end is unknown. */
export async function settleSend(
  store: ReceptionistStore,
  sendId: string,
  left: boolean,
  now = Date.now(),
): Promise<OutgoingSend | undefined> {
  const { outgoing } = installOf(store);
  const send = (await unknownSends(store, now)).find((one) => one.sendId === sendId);
  if (send === undefined) return undefined;
  const ref = send.messageRef;
  const people = await outgoing.peopleOf(sendId);
  // The receptionist's own file first: a stop in between leaves the send unknown, which still counts as sent.
  await store.transaction(async (tx) => {
    if (left) await keep(tx, store.contactSalt, send, people);
    else await takeBack(tx, store.contactSalt, ref, now);
  });
  if (left) await outgoing.settle(sendId, 'sent', now);
  else await outgoing.release(sendId);
  return send;
}

/** It went out. After a crash no row says so yet. */
async function keep(tx: Store, salt: string | undefined, send: OutgoingSend, people: readonly string[]): Promise<void> {
  const { messageRef: ref, purpose } = send;
  await tx.run(
    "update held_replies set send_unknown = 0, review_outcome = replace(review_outcome, 'unknown', 'sent') where id = ?",
    [ref],
  );
  if (salt !== undefined) await tidyReply(tx, salt, ref);
  const known = await tx.get("select 1 from message_record where direction = 'left' and message_ref = ?", [ref]);
  if (known !== undefined || salt === undefined) return;
  for (const [n, contactId] of people.entries())
    await recordLeft(tx, salt, {
      contactId,
      channelId: send.channelId,
      kind: purpose === 'call' ? 'call' : 'message',
      ref: n === 0 ? ref : `${ref}:${n}`,
      purpose,
      at: send.at,
    });
}

/** It did not: no row says it did, and the reply it was waits again. */
async function takeBack(tx: Store, salt: string | undefined, ref: string, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await tx.run(
    "delete from message_record where direction = 'left' and (message_ref = ? or substr(message_ref, 1, ?) = ?)",
    [ref, ref.length + 1, `${ref}:`],
  );
  const reply = await tx.get<{ session: string }>(
    "select session_id as session from held_replies where id = ? and state = 'sent' and send_unknown = 1",
    [ref],
  );
  if (reply === undefined) return;
  const another = await tx.get("select 1 from held_replies where session_id = ? and state in ('held', 'sending')", [
    reply.session,
  ]);
  if (another !== undefined) {
    // The conversation went on and has a newer draft: one waits at a time.
    await tx.run(
      `update held_replies set state = 'dropped', drop_reason = 'not_sent', dropped_at = ?, updated_at = ?,
         sent_text = null, sent_at = null, send_unknown = 0 where id = ?`,
      [at, at, ref],
    );
    if (salt !== undefined) await tidyReply(tx, salt, ref);
    return;
  }
  await tx.run(
    `update held_replies set state = 'held', sent_text = null, sent_at = null, send_unknown = 0, stop_reason = ?,
       updated_at = ?, expires_at = max(expires_at, ?) where id = ?`,
    [SAID_NOT_SENT, at, new Date(now + DAY_MS).toISOString(), ref],
  );
  await forgetReview(tx, ref);
  await tx.run(
    "update dispatch_items set state = 'drafted', sent_at = null, follow_up_due_at = null where reply_id = ? and state = 'sent'",
    [ref],
  );
}
