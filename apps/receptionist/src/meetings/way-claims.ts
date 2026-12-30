// One way into a meeting at a time (PANT-4311, s45-order). Whoever is about to start a way (the runner for each one it
// tries, a capture on this computer) asks here first, and the answer is written before the way starts:
//
// - `no` after a person's objection to this meeting (migration 0095). It is kept with the meeting, so it holds after a
//   restart. After "stop recording" the way that is in may go back in when its connection drops: it keeps nothing by
//   then. No other one may start.
// - `kept_out` for a meeting the calendar joins after a no to one of its twins: other entries, of any receptionist here,
//   for the same room at an overlapping time. It gets no objection of its own.
// - `taken` while another holder is live in the same room: another run, a capture, another receptionist, or another
//   Cardea on the same data (ways-live.ts). `unsure` when that holder has fallen silent: ask again in a moment.
import { newOpaqueId } from '../log/audit.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { SETUP_INCOMPLETE } from '../store/system-store.js';
import { roomKeys } from './rooms.js';
import type { RoomEntry } from './transcripts/own.js';
import { holdsNoMore, RENEW_MS, type Taken } from './ways-live.js';

export type Objection = 'refused' | 'removed' | 'asked_to_leave' | 'stop_recording' | 'notetaker' | 'right_withdrawn';

export type MayEnter = 'yes' | 'no' | 'kept_out' | 'taken' | 'unsure';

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

/** One joined by hand leaves for the next meeting only once that has begun: this long in it is not in it. */
const MAKES_ROOM_MS = 30_000;

/**
 * The other entries for one of these rooms at a time that overlaps, with the no to each and since when nothing said in
 * there is Cardea's any more. What the calendar planned is compared by its planned times alone: left a few seconds late,
 * it is not in the next one on the same link. Joined by hand it had no planned end, so there it is when it was over.
 * When a no was written down says nothing about that: it may be told a week later.
 */
const twinsOf = (db: Pick<Store, 'all'>, ask: { rooms: string; id: string; from: string; to: string }) =>
  db.all<{ why: Objection | null; not_after: string | null }>(
    `with twin as (
       select m.*, coalesce((select max(s.at) from meeting_states s
           where s.meeting_id = m.id and s.state in ('ended', 'failed')), m.ends_at) as over_at,
         coalesce((select max(c.stopped_at) from meeting_captures c
           where c.meeting_id = m.id and c.stop_reason in ('objection', 'removed')), '') as heard_until
       from meetings m where m.id <> ?2 and m.starts_at < ?3
         and m.id in (select meeting_id from meeting_rooms where room in (select value from json_each(?1))))
     select o.why, coalesce(t.not_after, case when m.state = 'ended'
         and m.reason in ('operator', 'handed_over', 'max_minutes', 'scheduled_end') then m.over_at end) as not_after
       from twin m left join meeting_objections o on o.meeting_id = m.id
         left join meeting_transcripts t on t.meeting_id = m.id
       where case when m.origin = 'operator' then min(m.ends_at, max(m.heard_until, m.over_at)) > ?5
         else m.ends_at > ?4 end`,
    [ask.rooms, ask.id, ask.to, ask.from, new Date(Date.parse(ask.from) + MAKES_ROOM_MS).toISOString()],
  );

/** Asks the file of this receptionist, open as `db`, and those of all others of the install. */
async function everywhere<T>(
  store: ReceptionistStore,
  db: Store,
  ask: (file: Pick<Store, 'all'>) => Promise<T[]>,
  unread?: (slug: string) => void,
): Promise<T[]> {
  const found = await ask(db);
  const install = installOf(store);
  for (const other of await install.listReceptionists()) {
    if (other.id === store.receptionistId || other.state === 'removing' || other.lastError === SETUP_INCOMPLETE)
      continue;
    // One whose file cannot be opened goes into no meeting either; it does not keep the others out of theirs.
    const theirs = await readReceptionistFile(install.home, other.slug, ask).catch(() => {
      unread?.(other.slug);
      return [];
    });
    found.push(...theirs);
  }
  return found;
}

export interface TwinWord {
  /** Somebody's no. */
  why?: Objection;
  /** The operator took it out there, or it had to go by their settings: nothing said later is fetched. */
  notAfter?: string;
}

/**
 * What was decided about this meeting under another entry: the same room, at an overlapping time, with any receptionist
 * of the install. Next week's meeting on the same link is a new one. It counts only for what the calendar starts: a
 * person who sends it in by hand has decided. `unread` hears of a receptionist whose file cannot be read.
 */
export async function wordOfTwins(
  store: ReceptionistStore,
  meetingId: string,
  db: Store = store,
  unread?: (slug: string) => void,
): Promise<TwinWord> {
  const meeting = await db.get<{ origin: string; starts_at: string; ends_at: string }>(
    'select origin, starts_at, ends_at from meetings where id = ?',
    [meetingId],
  );
  if (meeting?.origin !== 'invitation') return {};
  const rooms = await roomsOfMeeting(store, db, meetingId);
  if (rooms.length === 0) return {};
  const ask = { rooms: JSON.stringify(rooms), id: meetingId, from: meeting.starts_at, to: meeting.ends_at };
  const twins = await everywhere(store, db, (file) => twinsOf(file, ask), unread);
  const why = twins.find((twin) => twin.why !== null)?.why;
  const [notAfter] = twins.flatMap((twin) => twin.not_after ?? []).sort();
  return { ...(why == null ? {} : { why }), ...(notAfter === undefined ? {} : { notAfter }) };
}

const DAYS_MS = 2 * 24 * 60 * 60_000;

/**
 * Every other entry for one of the rooms of this meeting, about that day and with any receptionist of the install: what
 * comes before and after it there. One joined by hand had no planned end, so it was over when Cardea was out.
 */
export async function entriesBeside(
  store: ReceptionistStore,
  meetingId: string,
  startsAt: number,
  unread?: (slug: string) => void,
): Promise<RoomEntry[]> {
  const rooms = await roomsOfMeeting(store, store, meetingId);
  if (rooms.length === 0) return [];
  const about = (ms: number) => new Date(startsAt + ms).toISOString();
  const rows = await everywhere(
    store,
    store,
    (file) =>
      file.all<{ origin: string; state: string; starts_at: string; ends_at: string; out_at: string; no: number }>(
        `select m.origin, m.state, m.starts_at, m.ends_at,
             max(coalesce((select max(s.at) from meeting_states s where s.meeting_id = m.id and s.state = 'ended'), ''),
               coalesce((select max(coalesce(c.stopped_at, m.ends_at)) from meeting_captures c
                 where c.meeting_id = m.id), '')) as out_at,
             exists (select 1 from meeting_objections o where o.meeting_id = m.id) as no
           from meetings m where m.id <> ?2 and m.state <> 'cancelled' and m.starts_at > ?3 and m.starts_at < ?4
             and m.id in (select meeting_id from meeting_rooms where room in (select value from json_each(?1)))`,
        [JSON.stringify(rooms), meetingId, about(-DAYS_MS), about(DAYS_MS)],
      ),
    unread,
  );
  return rows.map((row) => {
    const byHand = row.origin === 'operator';
    const endsAt = Date.parse(row.ends_at);
    const outAt = row.out_at === '' ? endsAt : Date.parse(row.out_at);
    // While Cardea is still in there, nobody knows when it will be over.
    const over = byHand ? Math.min(endsAt, outAt) : Math.max(endsAt, outAt);
    return {
      byHand,
      startsAt: Date.parse(row.starts_at),
      endsAt,
      overAt: row.state === 'in_meeting' ? Number.POSITIVE_INFINITY : over,
      saidNo: Number(row.no) === 1,
    };
  });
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
    /**
     * Another Cardea took the room over, because this one had not been heard of for too long. `same`: it is in there for
     * this very meeting, which is its own to write about from now on.
     */
    lost?(same: boolean): void;
    /** The file of this receptionist could not be read, so whether somebody said no there is not known. */
    unread?(slug: string): void;
  } = {},
): WayHold {
  const holder = newOpaqueId();
  let timer: NodeJS.Timeout | undefined;
  let inside: string | undefined;
  let rooms: string[] = [];
  let by: string | undefined;
  /** Every way is out. What still waits for a file then writes nothing that stays. */
  let out = false;

  const claim = async (store: ReceptionistStore, way: string): Promise<Taken | undefined> => {
    const { waysLive } = installOf(store);
    const there = await waysLive.enter({ holder, receptionistId: store.receptionistId, meetingId, way, rooms });
    by = there !== undefined && there.by !== store.receptionistId ? there.by : undefined;
    if (out && there === undefined) await waysLive.release(holder);
    return there;
  };

  const ask = async (store: ReceptionistStore, db: Store, way: string): Promise<MayEnter> => {
    const refused = async () => {
      const why = opts.ownVoice === true ? undefined : await objectionTo(db, meetingId);
      return why !== undefined && !(why === 'stop_recording' && inside === way);
    };
    if (await refused()) return 'no';
    if (opts.byHand !== true && (await wordOfTwins(store, meetingId, db, opts.unread)).why !== undefined)
      return 'kept_out';
    // What it once held it holds until it is out, also when its meeting is over and its link is gone.
    rooms = [...new Set([...rooms, ...(await roomsOfMeeting(store, db, meetingId))])];
    const there = await claim(store, way);
    if (there !== undefined) return there.silent ? 'unsure' : 'taken';
    if (out) return 'taken';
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
      if (out || inside === undefined || (await installOf(store).waysLive.renew(holder)) || out) return;
      const there = await claim(store, inside);
      if (out || there === undefined || there.silent) return;
      clearInterval(timer);
      timer = undefined;
      opts.lost?.(there.meetingId === meetingId && there.by === store.receptionistId);
    }).catch(() => {}); // The next one is soon; a file that is closed has nothing live any more.

  return {
    async enter(way, within) {
      let may: MayEnter = 'unsure';
      out = false;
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
      out = true;
      clearInterval(timer);
      timer = undefined;
      holdsNoMore(holder);
      const letGo = () => on((store) => installOf(store).waysLive.release(holder));
      // Not deleted, it keeps nobody of this program out, and the others only until it has been silent for long enough.
      await letGo().catch(letGo);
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

/** Those of the attempt it is at now. What came before the service was cut off is the past; what is not set up stays so. */
export const triesNow = (db: Pick<Store, 'all'>, meetingId: string): Promise<StoredTry[]> =>
  db.all<StoredTry>(
    `select way, came, at from meeting_way_tries where meeting_id = ?1 and (came = 'not_set_up' or at >= coalesce(
       (select max(at) from meeting_states where meeting_id = ?1 and state = 'joining' and reason = 'lost'), ''))
       order by idx`,
    [meetingId],
  );
