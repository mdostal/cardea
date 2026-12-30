// The install's list of ways into meetings that are live now (PANT-4311, registry migration 0044). It is what makes two
// receptionists, two ways and two running copies of Cardea on the same data see each other.
//
// A holder of this program is live while it is on the list below. One of another program is live while it renews its row:
// a host name and a process number say nothing, for a new container has another name and an old number is given out again.
// What a killed program left goes on looking live for `HOLDER_GONE_MS`. Then it is looked at twice, `RENEW_MS` apart in the
// time this computer is awake, before it is taken over: after a sleep every row is old, and the living renew theirs.
import { newOpaqueId } from '../log/audit.js';
import type { Store } from '../store/sqlite.js';

export const RENEW_MS = 10_000;
/** A holder of another program that has not renewed its row for this long is gone. */
export const HOLDER_GONE_MS = 30_000;

/** This run of the program. */
const START = newOpaqueId();
/** The holders of this program that are live. */
const mine = new Set<string>();

/** The silent holders of other programs: what their row said, and when this one first saw that. */
const silent = new Map<string, { seenAt: string; since: number }>();

/** A way that is out holds nothing any more, whether or not its row could be deleted. */
export const holdsNoMore = (holder: string): void => void mine.delete(holder);

interface LiveRow {
  holder: string;
  receptionist_id: string;
  meeting_id: string;
  start_id: string;
  seen_at: string;
}

/** `silent`: not heard of for too long, and to be looked at once more. */
function standing(row: LiveRow): 'live' | 'silent' | 'gone' {
  if (row.start_id === START) return mine.has(row.holder) ? 'live' : 'gone';
  // Also when it was seen "later" than now: a clock that was set back must not keep a meeting taken.
  if (Math.abs(Date.now() - Date.parse(row.seen_at)) <= HOLDER_GONE_MS) {
    silent.delete(row.holder);
    return 'live';
  }
  // A clock that stands still while the computer sleeps.
  const now = performance.now();
  const before = silent.get(row.holder);
  if (before?.seenAt !== row.seen_at) {
    silent.set(row.holder, { seenAt: row.seen_at, since: now });
    return 'silent';
  }
  return now - before.since >= RENEW_MS ? 'gone' : 'silent';
}

/** Why a way may not start: who is in there, or `silent`: whoever was has not been heard of; ask again in a moment. */
export type Taken = { by: string; meetingId: string; silent: boolean };

export interface LiveWay {
  holder: string;
  receptionistId: string;
  meetingId: string;
  way: string;
  /** The rooms it goes into, hashed (rooms.ts). */
  rooms: readonly string[];
}

export interface WaysLive {
  /** Written before the way starts. Undefined: nobody else is there. */
  enter(live: LiveWay): Promise<Taken | undefined>;
  /** Says that it is still there; false when its row was taken over meanwhile. */
  renew(holder: string): Promise<boolean>;
  release(holder: string): Promise<void>;
  /** The meetings of a receptionist that another running program is in: none of this one's business. */
  elsewhere(receptionistId: string): Promise<Set<string>>;
}

const ROWS = 'select l.holder, l.receptionist_id, l.meeting_id, l.start_id, l.seen_at from meeting_ways_live l';

export function waysLive(db: Store): WaysLive {
  const seen = () => new Date().toISOString();
  return {
    async enter({ holder, receptionistId, meetingId, way, rooms }) {
      // Before the write: another holder of this program that reads the row finds this one live.
      const had = mine.has(holder);
      mine.add(holder);
      let entered = false;
      try {
        return await db.transaction(async (tx) => {
          const others = await tx.all<LiveRow>(
            `${ROWS} where l.holder <> ?1 and (l.meeting_id = ?2 or exists (select 1 from meeting_way_rooms r
               where r.holder = l.holder and r.room in (select value from json_each(?3))))`,
            [holder, meetingId, JSON.stringify(rooms)],
          );
          const stand = others.map((row) => ({ row, how: standing(row) })).filter(({ how }) => how !== 'gone');
          const there = stand.find(({ how }) => how === 'live') ?? stand[0];
          if (there !== undefined)
            return {
              by: there.row.receptionist_id,
              meetingId: there.row.meeting_id,
              silent: there.how === 'silent',
            };
          for (const gone of others) {
            await tx.run('delete from meeting_ways_live where holder = ?', [gone.holder]);
            silent.delete(gone.holder);
          }
          await tx.run(
            `insert into meeting_ways_live (holder, receptionist_id, meeting_id, way, start_id, seen_at)
               values (?, ?, ?, ?, ?, ?) on conflict (holder) do update set way = excluded.way, seen_at = excluded.seen_at`,
            [holder, receptionistId, meetingId, way, START, seen()],
          );
          for (const room of rooms)
            await tx.run('insert into meeting_way_rooms (holder, room) values (?, ?) on conflict do nothing', [
              holder,
              room,
            ]);
          entered = true;
          return undefined;
        });
      } finally {
        if (!entered && !had) mine.delete(holder);
      }
    },
    renew: async (holder) =>
      (await db.run('update meeting_ways_live set seen_at = ? where holder = ?', [seen(), holder])).changes === 1,
    async release(holder) {
      holdsNoMore(holder);
      await db.run('delete from meeting_ways_live where holder = ?', [holder]);
    },
    async elsewhere(receptionistId) {
      const rows = await db.all<LiveRow>(`${ROWS} where l.receptionist_id = ?`, [receptionistId]);
      return new Set(
        rows.filter((row) => row.start_id !== START && standing(row) !== 'gone').map((row) => row.meeting_id),
      );
    },
  };
}
