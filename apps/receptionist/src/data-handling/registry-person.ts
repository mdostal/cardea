// What the install's own file holds of one person (s46-gate, PANT-4339): sends on their way, messages waiting at the
// shared desk, what was decided about their mails and bookings, and changes that wait for an approval.
import { deskThreadKey } from '../desk/thread-key.js';
import { outgoingSends } from '../outgoing/sends.js';
import type { Store } from '../store/sqlite.js';
import { addressTest, type RatedItem } from './person-address.js';
import { holdsWholeAddress } from './whole-address.js';

export interface PersonInRegistry {
  readonly slug: string;
  readonly salt: string;
  readonly contactIds: readonly string[];
  /** Their addresses, where they are known. */
  readonly addresses: readonly string[];
  readonly replyIds: readonly string[];
  readonly rated: readonly RatedItem[];
  /** The approval that is being carried out: it wipes itself when it is done. */
  readonly approvalId?: string | undefined;
}

/** Every text in a stored input. */
const textsIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : typeof value === 'object' && value !== null
      ? Object.values(value).flatMap(textsIn)
      : [];

/** Returns how many changes that waited for an approval went with the person. */
export async function forgetInRegistry(store: Store, person: PersonInRegistry): Promise<number> {
  await outgoingSends(store).forget(person.contactIds);
  return store.transaction(async (tx) => {
    for (const { kind, channel, id } of person.rated)
      for (const table of ['value_outcomes', 'value_feedback', 'value_suggestions'])
        await tx.run(`delete from ${table} where slug = ? and item_kind = ? and channel_id = ? and item_id = ?`, [
          person.slug,
          kind,
          channel,
          id,
        ]);

    const theirs = addressTest(person.salt, person.contactIds);
    const replies = new Set(person.replyIds);
    for (const row of await tx.all<{
      id: string;
      connection: string;
      thread: string;
      staged: string | null;
      reply: string | null;
      question: string | null;
      notice: string | null;
    }>(
      `select id, connection_id as connection, thread_key as thread, staged_json as staged, reply_id as reply,
              question_id as question, notice_id as notice from desk_items`,
    )) {
      const profile = row.staged === null ? null : (JSON.parse(row.staged) as { profile: string }).profile;
      if (
        theirs(profile) ||
        [row.reply, row.question, row.notice].some((id) => id !== null && replies.has(id)) ||
        person.addresses.some((address) => deskThreadKey(row.connection, address) === row.thread)
      ) {
        await tx.run('delete from desk_item_events where item_id = ?', [row.id]);
        await tx.run('delete from desk_items where id = ?', [row.id]);
      }
    }

    // A change that waits for a yes and names them, or one of their replies, is not made any more: what it holds cannot
    // be taken out of it. That goes for a second request to forget them too.
    const names = [...person.replyIds, ...person.contactIds];
    const waiting = (
      await tx.all<{ id: string; input: string }>(
        "select id, input_json as input from approvals where input_json <> '{}' and id is not ?",
        [person.approvalId ?? null],
      )
    ).filter(
      ({ input }) =>
        names.some((name) => input.includes(name)) ||
        // However it is spelled: a number with spaces is the same number.
        textsIn(JSON.parse(input)).some(theirs) ||
        person.addresses.some((address) => holdsWholeAddress(input, address.toLowerCase())),
    );
    for (const { id } of waiting) {
      await tx.run('delete from approval_secrets where approval_id = ?', [id]);
      await tx.run(
        `update approvals set status = case when status = 'pending' then 'expired' else status end,
           input_json = '{}', summary = 'expired', ran_out_until = null where id = ?`,
        [id],
      );
    }
    return waiting.length;
  });
}
