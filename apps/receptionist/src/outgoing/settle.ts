// Sends whose end nobody knows (s46-gate, D181): they count as sent. At a start this sorts out what a crash left
// behind; later the operator says whether one went out.
import { markHeldReplySent, releaseHeldReplyClaim } from '../replies/store.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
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
        // One approved in Human Review is finished there, which also tells that service what came of it.
        const cut = await file.store.all<{ id: string; text: string }>(
          `select id, coalesce(edited_text, draft_text) as text from held_replies
            where state = 'sending' and coalesce(review_state, '') <> 'used'`,
        );
        for (const { id, text } of cut) {
          const send = await outgoing.ofMessage(file.store.receptionistId, id);
          const at = new Date(now());
          if (send === undefined) await releaseHeldReplyClaim(file.store, id, at, CUT_OFF);
          else {
            await markHeldReplySent(file.store, id, text, new Date(send.at));
            if (send.state === 'unknown')
              await file.store.run("update held_replies set send_unknown = 1 where id = ? and state = 'sent'", [id]);
          }
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      warn(slug, error);
    }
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
    else await takeBack(tx, ref, now);
  });
  if (left) await outgoing.settle(sendId, 'sent', now);
  else await outgoing.release(sendId);
  return send;
}

/** It went out. After a crash no row says so yet. */
async function keep(tx: Store, salt: string | undefined, send: OutgoingSend, people: readonly string[]): Promise<void> {
  const { messageRef: ref, purpose } = send;
  await tx.run('update held_replies set send_unknown = 0 where id = ?', [ref]);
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
async function takeBack(tx: Store, ref: string, now: number): Promise<void> {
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
    return;
  }
  await tx.run(
    `update held_replies set state = 'held', sent_text = null, sent_at = null, send_unknown = 0, stop_reason = ?,
       updated_at = ?, expires_at = max(expires_at, ?), review_state = null, review_request_id = null,
       review_outcome = null, review_note = null, review_at = null where id = ?`,
    [SAID_NOT_SENT, at, new Date(now + DAY_MS).toISOString(), ref],
  );
  await tx.run(
    "update dispatch_items set state = 'drafted', sent_at = null, follow_up_due_at = null where reply_id = ? and state = 'sent'",
    [ref],
  );
}
