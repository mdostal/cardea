// A meeting's proposals expire with their sources (PANT-2884, migration 0034). The review rows of a meeting
// go when the meeting goes (the `meetings.keep_days` purge, an organiser erase) and a person's row goes when
// the transcript turns it came from go (`forget_meeting_contact`); the outbox is in `install/memory.db`, out
// of reach of those cascades and triggers, so this removes every meeting proposal of the receptionist whose
// person has no review row any more. A row already `sent` goes too: the contact book keeps the record the
// operator approved, and Cardea keeps no copy of it.
import type { Store } from '../store/sqlite.js';
import { meetingPersonContactId } from './meeting.js';

/** Deletes the meeting proposals whose person the receptionist's file no longer holds; returns how many. */
export async function forgetGoneMeetingPeople(
  db: Store & { readonly installMemory?: Store | undefined },
  receptionistId: string,
  salt: string,
): Promise<number> {
  const outbox = db.installMemory;
  if (outbox === undefined) return 0;
  const people = await db.all<{ meeting_id: string; person: string }>(
    'select meeting_id, person from meeting_contacts where person is not null',
  );
  const live = people.map((row) => meetingPersonContactId(salt, row.meeting_id, row.person));
  return outbox.transaction(async (tx) => {
    await tx.run('pragma secure_delete = on');
    const done = await tx.run(
      `delete from contacts_outbox where receptionist_id = ? and source_kind = 'meeting'
         and contact_id not in (select value from json_each(?))`,
      [receptionistId, JSON.stringify(live)],
    );
    return done.changes;
  });
}
