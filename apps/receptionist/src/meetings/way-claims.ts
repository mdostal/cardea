// One way into a meeting at a time (PANT-4311, s45-order). Whoever is about to start a way (the runner for each one it
// tries, a capture on this computer) asks here first, and the answer is written before the way starts:
//
// - `no` after a person's objection to this meeting (migration 0095). It is kept with the meeting, so it holds after a
//   restart. After "stop recording" the way that is in may go back in when its connection drops: it keeps nothing by
//   then. No other one may start.
// - `taken` while another holder is live: another run, a capture, or another Cardea on the same data. A holder of this
//   process is live while it is on the list below; one of another process while it renewed its row lately, and its
//   process is still there. What a killed service left is neither, and is taken over.
import { hostname } from 'node:os';
import { newOpaqueId } from '../log/audit.js';
import type { Store } from '../store/sqlite.js';

export type Objection = 'refused' | 'removed' | 'asked_to_leave' | 'stop_recording' | 'notetaker' | 'right_withdrawn';

export type MayEnter = 'yes' | 'no' | 'taken';

const RENEW_MS = 20_000;
/** A holder of another process that has not renewed its row for this long is gone. */
export const HOLDER_GONE_MS = 90_000;

/** The holders of this process that are live. */
const mine = new Set<string>();
const here = { host: hostname(), pid: process.pid };

interface LiveRow {
  way: string;
  holder: string;
  host: string;
  pid: number;
  seen_at: string;
}

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isLive(row: LiveRow): boolean {
  const own = row.host === here.host && Number(row.pid) === here.pid;
  if (own) return mine.has(row.holder);
  if (Date.now() - Date.parse(row.seen_at) > HOLDER_GONE_MS) return false;
  return row.host !== here.host || processRuns(Number(row.pid));
}

/** Somebody's no to this meeting; the first one stands. */
export async function objectTo(db: Store, meetingId: string, why: Objection, now: number): Promise<void> {
  await db.run(
    'insert into meeting_objections (meeting_id, why, at) values (?, ?, ?) on conflict (meeting_id) do nothing',
    [meetingId, why, new Date(now).toISOString()],
  );
}

export async function objectionTo(db: Pick<Store, 'get'>, meetingId: string): Promise<Objection | undefined> {
  return (await db.get<{ why: Objection }>('select why from meeting_objections where meeting_id = ?', [meetingId]))
    ?.why;
}

/** The meetings a live holder of another process has a way into: none of this one's business. */
export async function heldElsewhere(db: Pick<Store, 'all'>): Promise<Set<string>> {
  const rows = await db.all<LiveRow & { meeting_id: string }>('select * from meeting_way_live');
  return new Set(rows.filter((row) => !mine.has(row.holder) && isLive(row)).map((row) => row.meeting_id));
}

/** The right to be in one meeting, one way at a time. */
export interface WayHold {
  /** Asked, and written down, before a way starts. `db` when a transaction is open. */
  enter(way: string, db?: Store): Promise<MayEnter>;
  /** Every way of this holder is out. */
  release(): Promise<void>;
}

export function holdWays(
  meetingId: string,
  /** Runs a write on the receptionist's file. */
  on: (run: (db: Store) => Promise<unknown>) => Promise<unknown>,
  /** The operator's own microphone is nobody's objection to them. */
  opts: { ownVoice?: boolean } = {},
): WayHold {
  const holder = newOpaqueId();
  let timer: NodeJS.Timeout | undefined;
  const seen = () => new Date().toISOString();

  const claim = (db: Store, way: string) =>
    db.transaction(async (tx): Promise<MayEnter> => {
      const live = await tx.get<LiveRow>(
        'select way, holder, host, pid, seen_at from meeting_way_live where meeting_id = ?',
        [meetingId],
      );
      const why = opts.ownVoice === true ? undefined : await objectionTo(tx, meetingId);
      const goesBack = why === 'stop_recording' && live?.holder === holder && live.way === way;
      if (why !== undefined && !goesBack) return 'no';
      if (live !== undefined && live.holder !== holder && isLive(live)) return 'taken';
      // The same room under another meeting of this receptionist: sent there twice by hand, or invited twice.
      const same = await tx.all<LiveRow>(
        `select l.way, l.holder, l.host, l.pid, l.seen_at from meeting_way_live l
           join meeting_targets theirs on theirs.meeting_id = l.meeting_id join meeting_targets own on own.meeting_id = ?
           where l.meeting_id <> own.meeting_id and (theirs.link = own.link or
             (theirs.e164 = own.e164 and theirs.digits = own.digits))`,
        [meetingId],
      );
      if (same.some(isLive)) return 'taken';
      await tx.run(
        `insert into meeting_way_live (meeting_id, way, holder, host, pid, seen_at) values (?, ?, ?, ?, ?, ?)
           on conflict (meeting_id) do update set way = excluded.way, holder = excluded.holder, host = excluded.host,
             pid = excluded.pid, seen_at = excluded.seen_at`,
        [meetingId, way, holder, here.host, here.pid, seen()],
      );
      return 'yes';
    });

  return {
    async enter(way, db) {
      // Before the write: another holder of this process that reads the row finds this one live.
      const had = mine.has(holder);
      mine.add(holder);
      let may: MayEnter = 'taken';
      try {
        if (db !== undefined) may = await claim(db, way);
        else await on(async (own) => (may = await claim(own, way)));
      } finally {
        if (may !== 'yes' && !had) mine.delete(holder);
      }
      if (may === 'yes' && timer === undefined) {
        timer = setInterval(() => {
          void on((own) => own.run('update meeting_way_live set seen_at = ? where holder = ?', [seen(), holder])).catch(
            () => {}, // The next one is soon; a file that is closed has nothing live any more.
          );
        }, RENEW_MS);
        timer.unref();
      }
      return may;
    },
    async release() {
      clearInterval(timer);
      timer = undefined;
      try {
        await on((db) => db.run('delete from meeting_way_live where holder = ?', [holder]));
      } finally {
        mine.delete(holder);
      }
    },
  };
}

/** What came of one way into a meeting, for the operator. `not_set_up`: it is in the order, and nothing can go there. */
export interface StoredTry {
  way: string;
  came: string;
  at: string;
}

export async function noteTry(db: Store, meetingId: string, tried: { way: string; came: string }, now: number) {
  await db.run(
    `insert into meeting_way_tries (meeting_id, idx, way, came, at)
       select ?, coalesce(max(idx), -1) + 1, ?, ?, ? from meeting_way_tries where meeting_id = ?`,
    [meetingId, tried.way, tried.came, new Date(now).toISOString(), meetingId],
  );
}

export const triesOf = (db: Pick<Store, 'all'>, meetingId: string): Promise<StoredTry[]> =>
  db.all<StoredTry>('select way, came, at from meeting_way_tries where meeting_id = ? order by idx', [meetingId]);
