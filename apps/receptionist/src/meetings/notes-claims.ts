// Which receptionist of the install takes notes in one of the operator's own meetings (PANT-4248). Several can have
// "Take notes in my meetings" on for the same calendar; the first that plans a meeting has it, and the others stay out.
//
// - A meeting goes by digests: of its event, and of its link with its start, so that a copy of it under another name
//   is the same one. The registry learns nothing else about it.
// - A claim is given back when the receptionist does not go after all. "Not this one" holds for every receptionist.
import { createHash } from 'node:crypto';
import type { CalendarEvent } from '../contracts/calendar.js';
import type { Store } from '../store/sqlite.js';

export type ClaimAnswer = 'mine' | 'other' | 'left_out';

const digest = (...parts: string[]): string => createHash('sha256').update(parts.join('\n')).digest('base64url');
const iso = (time: string): string => new Date(time).toISOString();

export const linkKey = (link: string, start: string): string => digest('link', link, iso(start));
/** One date of an event. */
export const dateKey = (uid: string, originalStart: string): string => digest('date', uid, iso(originalStart));

/** The names of one copy of a meeting. A single event keeps the first when it is moved; one of a series has none. */
export const claimKeys = (
  uid: string,
  { originalStart, start }: Pick<CalendarEvent, 'originalStart' | 'start'>,
  link: string,
  series: boolean,
): string[] => [...(series ? [] : [digest('event', uid)]), dateKey(uid, originalStart), linkKey(link, start)];

export interface NoteClaims {
  /**
   * Takes the meeting for this receptionist, unless another one has it or the operator left it out. `anew` is the
   * operator asking for it after all: a "Not this one" is then taken back.
   */
  claim(receptionistId: string, keys: readonly string[], endsAt: string, anew?: boolean): Promise<ClaimAnswer>;
  /** What a claim would answer; nothing is written. Undefined: nobody has it. */
  look(receptionistId: string, keys: readonly string[]): Promise<ClaimAnswer | undefined>;
  /** "Not this one": no receptionist takes it. */
  leaveOut(receptionistId: string, keys: readonly string[], endsAt: string): Promise<void>;
  /** Gives back every claim of this receptionist that is not among `kept`, and forgets the meetings long over. */
  release(receptionistId: string, kept: readonly string[], now: number): Promise<void>;
}

/** How long a claim outlives its meeting: one that runs over is still the same meeting. */
const OVER_MS = 24 * 60 * 60_000;

export function noteClaims(db: Store): NoteClaims {
  const look = async (tx: Store, receptionistId: string, keys: readonly string[]): Promise<ClaimAnswer | undefined> => {
    const rows = await tx.all<{ receptionist_id: string; left_out: number }>(
      'select receptionist_id, left_out from meeting_note_claims where meeting_key in (select value from json_each(?))',
      [JSON.stringify(keys)],
    );
    if (rows.some((row) => Number(row.left_out) === 1)) return 'left_out';
    if (rows.some((row) => row.receptionist_id !== receptionistId)) return 'other';
    return rows.length > 0 ? 'mine' : undefined;
  };
  const write = async (tx: Store, id: string, keys: readonly string[], endsAt: string, leftOut: 0 | 1) => {
    for (const key of keys) {
      await tx.run(
        `insert into meeting_note_claims (meeting_key, receptionist_id, left_out, ends_at) values (?, ?, ?, ?)
         on conflict (meeting_key) do update set receptionist_id = excluded.receptionist_id,
           left_out = excluded.left_out, ends_at = excluded.ends_at`,
        [key, id, leftOut, iso(endsAt)],
      );
    }
  };
  return {
    look: (receptionistId, keys) => look(db, receptionistId, keys),
    claim: (receptionistId, keys, endsAt, anew = false) =>
      db.transaction(async (tx) => {
        const there = await look(tx, receptionistId, keys);
        if (there === 'other' || (there === 'left_out' && !anew)) return there;
        await write(tx, receptionistId, keys, endsAt, 0);
        return 'mine';
      }),
    leaveOut: (receptionistId, keys, endsAt) => db.transaction((tx) => write(tx, receptionistId, keys, endsAt, 1)),
    release: (receptionistId, kept, now) =>
      db.transaction(async (tx) => {
        await tx.run(
          `delete from meeting_note_claims where ends_at < ? or (receptionist_id = ? and left_out = 0
             and meeting_key not in (select value from json_each(?)))`,
          [new Date(now - OVER_MS).toISOString(), receptionistId, JSON.stringify(kept)],
        );
      }),
  };
}
