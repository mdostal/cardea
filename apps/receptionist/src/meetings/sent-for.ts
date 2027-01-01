// The meetings the operator sent an assistant to from their own calendars (PANT-3758), and those they took it
// back out of. Which calendar one was read from is kept so that a move or a cancellation there is followed.
import type { Store } from '../store/sqlite.js';

export interface SentFor {
  meetingId: string;
  eventUid: string;
  originalStart: string;
  calendar: string;
}

/** Sends for a stored meeting, or for one that was taken back. Run it before the meeting is decided again. */
export async function markSent(tx: Store, meetingId: string, calendar: string, now: number): Promise<void> {
  await tx.run(
    `insert into meeting_sent_for (meeting_id, calendar, withdrawn, updated_at) values (?, ?, 0, ?)
     on conflict (meeting_id) do update set calendar = excluded.calendar, withdrawn = 0, updated_at = excluded.updated_at`,
    [meetingId, calendar, new Date(now).toISOString()],
  );
}

/** Takes the assistant back out: no calendar brings the meeting back until it is sent for again. */
export async function markWithdrawn(tx: Store, meetingId: string, now: number): Promise<void> {
  await tx.run(
    `insert into meeting_sent_for (meeting_id, calendar, withdrawn, updated_at) values (?, null, 1, ?)
     on conflict (meeting_id) do update set withdrawn = 1, updated_at = excluded.updated_at`,
    [meetingId, new Date(now).toISOString()],
  );
}

/** The operator wants it after all, in another way than by sending: a calendar can bring it back again. */
export async function clearWithdrawn(tx: Store, meetingId: string): Promise<void> {
  await tx.run('delete from meeting_sent_for where meeting_id = ? and withdrawn = 1', [meetingId]);
}

export async function isWithdrawn(db: Store, meetingId: string): Promise<boolean> {
  const row = await db.get('select 1 as found from meeting_sent_for where meeting_id = ? and withdrawn = 1', [
    meetingId,
  ]);
  return row !== undefined;
}

/** Whether the operator sent for the meeting and did not take it back. */
export async function isSent(db: Store, meetingId: string): Promise<boolean> {
  const row = await db.get('select 1 as found from meeting_sent_for where meeting_id = ? and withdrawn = 0', [
    meetingId,
  ]);
  return row !== undefined;
}

/** How long a meeting that was cancelled or missed is looked for again: it can come back on a later day. */
const BACK_MS = 30 * 24 * 60 * 60_000;

/** The meetings sent for that may still change: those not over, and not in a state nothing brings back. */
export async function sentFor(db: Store, from: string): Promise<SentFor[]> {
  const rows = await db.all<{ meeting_id: string; event_uid: string; original_start: string; calendar: string }>(
    `select s.meeting_id, m.event_uid, m.original_start, s.calendar
       from meeting_sent_for s join meetings m on m.id = s.meeting_id
      where s.withdrawn = 0 and s.calendar is not null
        and ((m.state in ('held', 'scheduled', 'skipped') and m.ends_at > ?)
          or (m.state in ('missed', 'cancelled') and m.ends_at > ?))`,
    [new Date(from).toISOString(), new Date(Date.parse(from) - BACK_MS).toISOString()],
  );
  return rows.map((row) => ({
    meetingId: row.meeting_id,
    eventUid: row.event_uid,
    originalStart: row.original_start,
    calendar: row.calendar,
  }));
}

/**
 * A single event that moved is known by a new start: the meeting follows it. Where another stored meeting has
 * that start already (the receptionist was invited to it too), that one is sent for instead. Returns the meeting
 * the event is now.
 */
export async function follow(db: Store, sent: SentFor, originalStart: string, now: number): Promise<string> {
  return db.transaction(async (tx) => {
    const start = new Date(originalStart).toISOString();
    const other = await tx.get<{ id: string }>('select id from meetings where event_uid = ? and original_start = ?', [
      sent.eventUid,
      start,
    ]);
    if (other === undefined) {
      await tx.run('update meetings set original_start = ? where id = ?', [start, sent.meetingId]);
      return sent.meetingId;
    }
    if (await isWithdrawn(tx, other.id)) return other.id;
    await tx.run('delete from meeting_sent_for where meeting_id = ? and withdrawn = 0', [sent.meetingId]);
    await markSent(tx, other.id, sent.calendar, now);
    return other.id;
  });
}

/** The operator sent it to this meeting: by hand, or it came from one of their own calendars. */
export async function sentByOperator(db: Pick<Store, 'get'>, meetingId: string): Promise<boolean> {
  const row = await db.get(
    `select 1 as found from meetings where id = ?1 and origin = 'operator'
       union all select 1 from meeting_notes_for where meeting_id = ?1
       union all select 1 from meeting_sent_for where meeting_id = ?1 and withdrawn = 0 limit 1`,
    [meetingId],
  );
  return row !== undefined;
}
