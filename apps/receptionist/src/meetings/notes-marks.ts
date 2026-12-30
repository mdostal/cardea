// Which stored meetings the receptionist only takes notes in, because the operator switched "Take notes in my
// meetings" on (PANT-4248). The mark is what makes a join a notes join, whatever the receptionist's own stance is.
import type { Store } from '../store/sqlite.js';
import type { MeetingReason, MeetingStoreState } from './store.js';

export interface NotesMark {
  meetingId: string;
  /** The operator's calendar it was read from. */
  calendar: string;
  /** What it is known by among the receptionists (./notes-claims.ts). */
  claims: string[];
  state: MeetingStoreState;
  reason: MeetingReason | null;
  startsAt: string;
  endsAt: string;
  eventUid: string;
  originalStart: string;
}

export async function markNotes(
  tx: Store,
  meetingId: string,
  { calendar, claims }: Pick<NotesMark, 'calendar' | 'claims'>,
  now: number,
): Promise<void> {
  await tx.run(
    `insert into meeting_notes_for (meeting_id, calendar, claims, updated_at) values (?, ?, ?, ?)
     on conflict (meeting_id) do update set calendar = excluded.calendar, claims = excluded.claims,
       updated_at = excluded.updated_at`,
    [meetingId, calendar, JSON.stringify(claims), new Date(now).toISOString()],
  );
}

export async function unmarkNotes(tx: Store, meetingId: string): Promise<void> {
  await tx.run('delete from meeting_notes_for where meeting_id = ?', [meetingId]);
}

export async function isForNotes(db: Store, meetingId: string): Promise<boolean> {
  return (await db.get('select 1 as found from meeting_notes_for where meeting_id = ?', [meetingId])) !== undefined;
}

/** The marked meetings that end after `from`, the earliest first. */
export async function notesMarks(db: Store, from: string): Promise<NotesMark[]> {
  const rows = await db.all<Record<string, string> & { reason: MeetingReason | null; state: MeetingStoreState }>(
    `select n.meeting_id, n.calendar, n.claims, m.state, m.reason, m.starts_at, m.ends_at, m.event_uid, m.original_start
       from meeting_notes_for n join meetings m on m.id = n.meeting_id where m.ends_at > ? order by m.starts_at, m.id`,
    [new Date(from).toISOString()],
  );
  return rows.map((row) => ({
    meetingId: row.meeting_id as string,
    calendar: row.calendar as string,
    claims: JSON.parse(row.claims as string) as string[],
    state: row.state,
    reason: row.reason,
    startsAt: row.starts_at as string,
    endsAt: row.ends_at as string,
    eventUid: row.event_uid as string,
    originalStart: row.original_start as string,
  }));
}

/** Nobody goes: another meeting is at that time, or the daily number is reached. */
const UNCOVERED = "((m.state = 'skipped' and m.reason = 'busy') or (m.state = 'held' and m.reason = 'daily_cap'))";

/** Notes since when a meeting has nobody, and forgets it for one that has somebody again. */
export async function noteUncovered(db: Store, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await db.run(
    `update meeting_notes_for set uncovered_at = ? where uncovered_at is null
       and exists (select 1 from meetings m where m.id = meeting_id and ${UNCOVERED})`,
    [at],
  );
  await db.run(
    `update meeting_notes_for set uncovered_at = null, told_at = null where uncovered_at is not null
       and not exists (select 1 from meetings m where m.id = meeting_id and ${UNCOVERED})`,
  );
}

/** The operator chose another meeting over this one, so they need not be told that nobody goes. */
export async function markPassedOver(tx: Store, meetingId: string, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await tx.run('update meeting_notes_for set uncovered_at = ?, told_at = ? where meeting_id = ?', [at, at, meetingId]);
}

export interface Uncovered {
  startsAt: string;
  endsAt: string;
  why: 'busy' | 'daily_cap';
}

/** How long before its start the operator is told that nobody goes. */
export const TELL_AHEAD_MS = 24 * 60 * 60_000;
/** Another receptionist with the same switch may still take it for this long, unless it begins sooner than SOON_MS. */
export const TELL_AFTER_MS = 10 * 60_000;
export const SOON_MS = 30 * 60_000;

/** The meetings to tell the operator about now, each once: they are marked as told here. */
export async function takeUntold(db: Store, now: number): Promise<Uncovered[]> {
  const at = (ms: number) => new Date(ms).toISOString();
  return db.transaction(async (tx) => {
    const rows = await tx.all<{ id: string; starts_at: string; ends_at: string; reason: Uncovered['why'] }>(
      `select m.id, m.starts_at, m.ends_at, m.reason from meeting_notes_for n join meetings m on m.id = n.meeting_id
        where n.told_at is null and n.uncovered_at is not null and ${UNCOVERED}
          and m.starts_at > ? and m.starts_at <= ? and (n.uncovered_at <= ? or m.starts_at <= ?)
        order by m.starts_at, m.id`,
      [at(now), at(now + TELL_AHEAD_MS), at(now - TELL_AFTER_MS), at(now + SOON_MS)],
    );
    for (const { id } of rows) {
      await tx.run('update meeting_notes_for set told_at = ? where meeting_id = ?', [at(now), id]);
    }
    return rows.map((row) => ({ startsAt: row.starts_at, endsAt: row.ends_at, why: row.reason }));
  });
}
