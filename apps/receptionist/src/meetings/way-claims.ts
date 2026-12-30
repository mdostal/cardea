// One way into a meeting at a time (PANT-4311, s45-order). Whoever is about to start a way (the runner for each one it
// tries, a capture on this computer) asks here first, and the answer is written before the way starts:
//
// - `no` after a person's objection to this meeting (migration 0095). It is kept with the meeting, so it holds after a
//   restart. After "stop recording" the way that is in may go back in when its connection drops: it keeps nothing by
//   then. No other one may start. A meeting the calendar joins also asks for the noes of its twins: other entries, of
//   any receptionist here, for the same room at an overlapping time.
// - `taken` while another holder is live in the same room: another run, a capture, another receptionist, or another
//   Cardea on the same data (ways-live.ts).
import { newOpaqueId } from '../log/audit.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { SETUP_INCOMPLETE } from '../store/system-store.js';
import { roomKeys } from './rooms.js';
import { RENEW_MS } from './ways-live.js';

export type Objection = 'refused' | 'removed' | 'asked_to_leave' | 'stop_recording' | 'notetaker' | 'right_withdrawn';

export type MayEnter = 'yes' | 'no' | 'taken';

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

const installOf = (store: ReceptionistStore): NonNullable<ReceptionistStore['install']> => {
  if (store.install === undefined) throw new Error('who is in a meeting is not known without the install');
  return store.install;
};

/** The meetings of this receptionist that another running Cardea has a way into: none of this one's business. */
export const heldElsewhere = (store: ReceptionistStore): Promise<Set<string>> =>
  installOf(store).waysLive.elsewhere(store.receptionistId);

/** The rooms of a meeting, hashed. Its link is deleted once it is over; they stay with it. */
async function roomsOfMeeting(store: ReceptionistStore, db: Store, meetingId: string): Promise<string[]> {
  const kept = await db.all<{ room: string }>('select room from meeting_rooms where meeting_id = ?', [meetingId]);
  if (kept.length > 0) return kept.map(({ room }) => room);
  // One from before there was that table.
  const row = await db.get<{ platform: string; link: string | null; e164: string | null; digits: string | null }>(
    `select m.platform, t.link, t.e164, t.digits from meeting_targets t join meetings m on m.id = t.meeting_id
       where t.meeting_id = ?`,
    [meetingId],
  );
  if (row === undefined) return [];
  return roomKeys(await ensureContactSalt(store), row.platform, {
    ...(row.link === null ? {} : { link: row.link }),
    ...(row.e164 === null || row.digits === null ? {} : { dialIn: { e164: row.e164, digits: row.digits } }),
  });
}

/** A no to another entry for one of these rooms, at a time that overlaps. */
const noToTwin = (db: Pick<Store, 'get'>, ask: { rooms: string; id: string; from: string; to: string }) =>
  db.get<{ why: Objection }>(
    `select o.why from meeting_rooms r join meetings m on m.id = r.meeting_id
         join meeting_objections o on o.meeting_id = r.meeting_id
       where r.room in (select value from json_each(?)) and r.meeting_id <> ?
         and m.starts_at < ? and max(m.ends_at, o.at) > ? order by o.at limit 1`,
    [ask.rooms, ask.id, ask.to, ask.from],
  );

/**
 * Whether somebody said no to this meeting under another entry: the same room, at an overlapping time, with any
 * receptionist of the install. Next week's meeting on the same link is a new one. It counts only for what the calendar
 * starts: a person who sends it in by hand has decided.
 */
export async function objectionToTwin(
  store: ReceptionistStore,
  meetingId: string,
  db: Store = store,
): Promise<Objection | undefined> {
  const meeting = await db.get<{ origin: string; starts_at: string; ends_at: string }>(
    'select origin, starts_at, ends_at from meetings where id = ?',
    [meetingId],
  );
  if (meeting?.origin !== 'invitation') return undefined;
  const rooms = await roomsOfMeeting(store, db, meetingId);
  if (rooms.length === 0) return undefined;
  const ask = { rooms: JSON.stringify(rooms), id: meetingId, from: meeting.starts_at, to: meeting.ends_at };
  const own = await noToTwin(db, ask);
  if (own !== undefined) return own.why;
  const install = installOf(store);
  for (const other of await install.listReceptionists()) {
    if (other.id === store.receptionistId || other.state === 'removing' || other.lastError === SETUP_INCOMPLETE)
      continue;
    // One whose file cannot be opened goes into no meeting either; it does not keep the others out of theirs.
    const no = await readReceptionistFile(install.home, other.slug, (file) => noToTwin(file, ask)).catch(
      () => undefined,
    );
    if (no !== undefined) return no.why;
  }
  return undefined;
}

/** The right to be in one meeting, one way at a time. */
export interface WayHold {
  /** Asked, and written down, before a way starts. `tx` when a transaction on the receptionist's file is open. */
  enter(way: string, within?: { store: ReceptionistStore; tx: Store }): Promise<MayEnter>;
  /** The receptionist that is in there, after `taken`; undefined when it is this one. */
  takenBy(): string | undefined;
  /** Every way of this holder is out. */
  release(): Promise<void>;
}

export function holdWays(
  meetingId: string,
  /** Runs something on the receptionist's file. */
  on: (run: (store: ReceptionistStore) => Promise<unknown>) => Promise<unknown>,
  opts: {
    /** The operator's own microphone is nobody's objection to them. */
    ownVoice?: boolean;
    /** A person started this: a no to another entry for the same room does not count. */
    byHand?: boolean;
    /** Another Cardea took the meeting over, because this one had not been heard of for too long. */
    lost?(): void;
  } = {},
): WayHold {
  const holder = newOpaqueId();
  let timer: NodeJS.Timeout | undefined;
  let inside: string | undefined;
  let rooms: string[] = [];
  let by: string | undefined;

  const claim = async (store: ReceptionistStore, way: string): Promise<boolean> => {
    const { waysLive } = installOf(store);
    const came = await waysLive.enter({ holder, receptionistId: store.receptionistId, meetingId, way, rooms });
    by = came.taken && came.by !== store.receptionistId ? came.by : undefined;
    return !came.taken;
  };

  const ask = async (store: ReceptionistStore, db: Store, way: string): Promise<MayEnter> => {
    const refused = async () => {
      const why = opts.ownVoice === true ? undefined : await objectionTo(db, meetingId);
      return why !== undefined && !(why === 'stop_recording' && inside === way);
    };
    if (await refused()) return 'no';
    if (opts.byHand !== true && (await objectionToTwin(store, meetingId, db)) !== undefined) return 'no';
    // What it once held it holds until it is out, also when its meeting is over and its link is gone.
    rooms = [...new Set([...rooms, ...(await roomsOfMeeting(store, db, meetingId))])];
    if (!(await claim(store, way))) return 'taken';
    // Somebody may have said no while it asked.
    if (await refused()) {
      if (inside === undefined) await installOf(store).waysLive.release(holder);
      return 'no';
    }
    inside = way;
    return 'yes';
  };

  const renew = () =>
    on(async (store) => {
      if (timer === undefined || inside === undefined) return;
      if ((await installOf(store).waysLive.renew(holder)) || (await claim(store, inside))) return;
      clearInterval(timer);
      timer = undefined;
      opts.lost?.();
    }).catch(() => {}); // The next one is soon; a file that is closed has nothing live any more.

  return {
    async enter(way, within) {
      let may: MayEnter = 'taken';
      if (within !== undefined) may = await ask(within.store, within.tx, way);
      else await on(async (store) => (may = await ask(store, store, way)));
      if (may === 'yes' && timer === undefined) {
        timer = setInterval(() => void renew(), RENEW_MS);
        timer.unref();
      }
      return may;
    },
    takenBy: () => by,
    async release() {
      clearInterval(timer);
      timer = undefined;
      await on((store) => installOf(store).waysLive.release(holder));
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
