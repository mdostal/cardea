// Where the notetaker fallback is kept (PANT-2763): the one module that reads and writes
// `meeting_fallbacks`. One row per meeting; the first signal writes it, and only that write sends the
// offer, so the operator is told once. A later objection still turns the objection on.
import type { Store } from '../../store/sqlite.js';
import { type FallbackAnswer, type FallbackSignal, isObjection } from './types.js';

export interface StoredFallback {
  meetingId: string;
  signal: FallbackSignal;
  objection: boolean;
  offeredAt: string;
  answer: FallbackAnswer | null;
  answeredAt: string | null;
}

interface FallbackRow {
  meeting_id: string;
  signal: FallbackSignal;
  objection: number;
  offered_at: string;
  answer: FallbackAnswer | null;
  answered_at: string | null;
}

const toFallback = (row: FallbackRow): StoredFallback => ({
  meetingId: row.meeting_id,
  signal: row.signal,
  objection: Number(row.objection) === 1,
  offeredAt: row.offered_at,
  answer: row.answer,
  answeredAt: row.answered_at,
});

export interface MeetingFallbackStore {
  /**
   * Records a signal. `offer` is true only for the first signal of the meeting, which is the one to tell
   * the operator about; a later objection turns the objection on without a second offer.
   */
  signal(meetingId: string, signal: FallbackSignal): Promise<{ offer: boolean; fallback: StoredFallback }>;
  /** Records the operator's answer to the offer, once; an answered offer keeps its first answer. */
  answer(meetingId: string, answer: FallbackAnswer): Promise<boolean>;
  get(meetingId: string): Promise<StoredFallback | undefined>;
  /** Whether a signal of this meeting was an objection: room audio of it is never captured. */
  objected(meetingId: string): Promise<boolean>;
  /** The meetings on at `at` with no signal yet, that a notetaker adapter is asked about. */
  unsignalled(at: string): Promise<{ id: string; startsAt: string; endsAt: string }[]>;
}

export function createMeetingFallbackStore(db: Store, now: () => number = Date.now): MeetingFallbackStore {
  const get = async (meetingId: string) => {
    const row = await db.get<FallbackRow>(
      'select meeting_id, signal, objection, offered_at, answer, answered_at from meeting_fallbacks where meeting_id = ?',
      [meetingId],
    );
    return row === undefined ? undefined : toFallback(row);
  };
  return {
    async signal(meetingId, signal) {
      const at = new Date(now()).toISOString();
      const objection = isObjection(signal) ? 1 : 0;
      const added = await db.run(
        `insert into meeting_fallbacks (meeting_id, signal, objection, offered_at) values (?, ?, ?, ?)
           on conflict (meeting_id) do nothing`,
        [meetingId, signal, objection, at],
      );
      if (added.changes === 0 && objection === 1) {
        await db.run('update meeting_fallbacks set objection = 1 where meeting_id = ?', [meetingId]);
      }
      const fallback = await get(meetingId);
      if (fallback === undefined) throw new Error('fallback row missing after insert');
      return { offer: added.changes > 0, fallback };
    },
    async answer(meetingId, answer) {
      const at = new Date(now()).toISOString();
      const done = await db.run(
        'update meeting_fallbacks set answer = ?, answered_at = ? where meeting_id = ? and answer is null',
        [answer, at, meetingId],
      );
      return done.changes > 0;
    },
    get,
    async objected(meetingId) {
      return (await get(meetingId))?.objection === true;
    },
    async unsignalled(at) {
      return db.all<{ id: string; startsAt: string; endsAt: string }>(
        `select m.id as id, m.starts_at as startsAt, m.ends_at as endsAt from meetings m
           where m.starts_at <= ? and m.ends_at > ? and m.state not in ('cancelled', 'joining', 'in_meeting')
             and not exists (select 1 from meeting_fallbacks f where f.meeting_id = m.id)
           order by m.starts_at limit 50`,
        [at, at],
      );
    },
  };
}
