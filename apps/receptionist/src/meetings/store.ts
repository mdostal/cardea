// Where a receptionist's meetings are kept (j3-meetings-store-policy-ops, meetings plan 4.7). The one
// module that reads and writes the meeting tables. Every change of state goes through `move`, which
// allows only the moves of MEETING_MOVES, appends to the meeting's history and, when the meeting will
// not be joined or is over, deletes its link and digits in the same transaction.
//
// Title, organiser and event uid are text from outside: stored as text, never interpreted here.
import type { JoinFailure, JoinRefusal, LeaveReason, MeetingPlatform, PolicyReason } from '../contracts/meeting.js';
import { newOpaqueId } from '../log/audit.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { Store } from '../store/sqlite.js';
import type { PolicyDay, PolicyDecision } from './policy.js';
import { roomKeys } from './rooms.js';
import { isWithdrawn } from './sent-for.js';
import type { MeetingStorePort } from './store-port.js';

export const MEETING_STORE_STATES = [
  'held',
  'scheduled',
  'declined',
  'joining',
  'in_meeting',
  'ended',
  'missed',
  'cancelled',
  'skipped',
  'failed',
] as const;
export type MeetingStoreState = (typeof MEETING_STORE_STATES)[number];

/**
 * Every allowed move; docs/meetings.md has the same table. `held` and `skipped` may be decided again
 * with another reason, and `joining` is entered again when the next joiner is tried, or from
 * `in_meeting` for the one rejoin after a dropped connection (PANT-2764). `cancelled` and
 * `missed` were never joined, so the calendar can bring one back: see `put`.
 */
export const MEETING_MOVES: Readonly<Record<MeetingStoreState, readonly MeetingStoreState[]>> = Object.freeze({
  held: ['held', 'scheduled', 'declined', 'missed', 'cancelled', 'skipped'],
  scheduled: ['held', 'declined', 'joining', 'missed', 'cancelled', 'skipped', 'failed'],
  joining: ['joining', 'in_meeting', 'ended', 'failed'],
  in_meeting: ['joining', 'ended', 'failed'],
  skipped: ['skipped', 'held', 'scheduled', 'cancelled'],
  declined: [],
  ended: [],
  missed: ['held', 'scheduled'],
  cancelled: ['held', 'scheduled'],
  failed: [],
});

/**
 * Why a meeting is in its state. `operator` is the operator's own approval, refusal or leave; `imported`
 * marks a meeting the operator made to hold a chat they saved (PANT-2758), which Cardea never joined;
 * `not_ready` waits because the readiness check found something missing (PANT-3284); `your_meeting` is
 * one of the operator's own, joined to take notes (PANT-4248).
 */
export type MeetingReason =
  PolicyReason | JoinRefusal | JoinFailure | LeaveReason | 'imported' | 'started_here' | 'not_ready' | 'your_meeting';

/** The states whose meeting still needs its way in. In every other state the target is deleted. */
const KEEPS_TARGET: readonly MeetingStoreState[] = ['held', 'scheduled', 'joining', 'in_meeting'];
/** The states that fill the receptionist's time. */
const TAKES_TIME: readonly MeetingStoreState[] = ['scheduled', 'joining', 'in_meeting'];

export interface MeetingTarget {
  link?: string;
  dialIn?: { e164: string; digits: string };
}

/** One occurrence of an invitation, or a meeting the operator asked to join. */
export interface MeetingOccurrence {
  origin: 'invitation' | 'operator';
  eventUid: string;
  /** The start this occurrence was first given (RECURRENCE-ID); with the uid it names the occurrence. */
  originalStart: string;
  sequence: number;
  startsAt: string;
  endsAt: string;
  platform: MeetingPlatform;
  target: MeetingTarget;
  organiser?: string;
  title?: string;
  agenda?: readonly string[];
  /** How many people besides the receptionist the invitation names; absent when nobody knows. */
  otherAttendees?: number;
  /** The invitation names the operator, so they are expected in the meeting. */
  operatorAttends?: boolean;
  /** What the invitation says of any address of the operator's (PANT-4525). */
  operatorSign?: 'expected' | 'declined';
}

export interface StoredMeeting extends Omit<MeetingOccurrence, 'target'> {
  id: string;
  state: MeetingStoreState;
  reason: MeetingReason | null;
  wayIn: 'link' | 'dial_in' | 'both' | 'none';
  joinerId: string | null;
}

export interface MeetingStateEntry {
  state: MeetingStoreState;
  reason: MeetingReason | null;
  at: string;
}

/** A move MEETING_MOVES does not have. Nothing was changed. */
export class MeetingMoveError extends Error {
  override name = 'MeetingMoveError';
  constructor(
    readonly from: MeetingStoreState,
    readonly to: MeetingStoreState,
  ) {
    super(`a meeting cannot go from ${from} to ${to}`);
  }
}

interface Row {
  id: string;
  origin: 'invitation' | 'operator';
  event_uid: string;
  original_start: string;
  sequence: number;
  starts_at: string;
  ends_at: string;
  state: MeetingStoreState;
  reason: MeetingReason | null;
  platform: MeetingPlatform;
  way_in: StoredMeeting['wayIn'];
  joiner_id: string | null;
  organiser: string | null;
  title: string | null;
  agenda: string | null;
  other_attendees: number | null;
  operator_attends: number;
}

const COLUMNS =
  'id, origin, event_uid, original_start, sequence, starts_at, ends_at, state, reason, platform, way_in, joiner_id, organiser, title, agenda, other_attendees, operator_attends';

const toMeeting = (row: Row): StoredMeeting => ({
  id: row.id,
  origin: row.origin,
  eventUid: row.event_uid,
  originalStart: row.original_start,
  sequence: row.sequence,
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  state: row.state,
  reason: row.reason,
  platform: row.platform,
  wayIn: row.way_in,
  joinerId: row.joiner_id,
  ...(row.organiser === null ? {} : { organiser: row.organiser }),
  ...(row.agenda === null ? {} : { agenda: row.agenda.split('\n') }),
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.other_attendees === null ? {} : { otherAttendees: Number(row.other_attendees) }),
  ...(Number(row.operator_attends) === 1 ? { operatorAttends: true } : {}),
});

const wayInText = ({ link, dialIn }: MeetingTarget): StoredMeeting['wayIn'] => {
  if (link !== undefined) return dialIn === undefined ? 'link' : 'both';
  return dialIn === undefined ? 'none' : 'dial_in';
};

/** One form for every stored time, so times compare as text. */
const iso = (time: string): string => new Date(time).toISOString();

/** The policy's decision, or the operator's own: they asked to join now, or for notes in their meetings. */
export type MeetingDecision = PolicyDecision | { act: 'join'; reason: 'operator' | 'your_meeting' };

const STATE_OF = { join: 'scheduled', hold: 'held', skip: 'skipped' } as const;
const decidedState = (decision: MeetingDecision): MeetingStoreState =>
  decision.reason === 'cancelled' ? 'cancelled' : STATE_OF[decision.act];

/** Decides a meeting given what else is on its day; the store runs it inside the writing transaction. */
export type DecideMeeting = (day: PolicyDay) => MeetingDecision;

export interface MeetingStore extends MeetingStorePort {
  /**
   * Stores an occurrence, once however often it is given. A new one is decided. A known one is decided
   * again, so that a changed setting or a free hour counts; only the operator's own approval stands, until
   * the times, the organiser or the way in change. One that was declined, joined or is over stays as it
   * is, except that a cancelled one that is on the calendar again, and a missed one that was moved to a
   * later time, are decided as new. One the operator took back stays cancelled. An older sequence changes nothing.
   * `within` runs for a new one, in the same transaction, before it commits.
   */
  put(
    occurrence: MeetingOccurrence,
    decide: DecideMeeting,
    within?: (tx: Store, id: string) => Promise<void>,
  ): Promise<{ id: string; state: MeetingStoreState }>;
  get(id: string): Promise<StoredMeeting | undefined>;
  /** Upcoming first by start, newest start on top. */
  list(limit: number): Promise<StoredMeeting[]>;
  history(id: string): Promise<MeetingStateEntry[]>;
  /** The link and digits; undefined once they are deleted. */
  target(id: string): Promise<MeetingTarget | undefined>;
  /** What else is on the day of `meeting`. */
  day(meeting: { id?: string; startsAt: string }): Promise<PolicyDay>;
  /** One move. `within` runs in the same transaction, before it commits. */
  move(
    id: string,
    to: MeetingStoreState,
    change: { reason?: MeetingReason; joinerId?: string; at?: string },
    within?: (tx: Store) => Promise<void>,
  ): Promise<StoredMeeting>;
  /** The occurrences of invitations that end after `from`, whatever became of them. */
  invitations(from: string): Promise<StoredMeeting[]>;
  /** The held and scheduled meetings that start before or at `until`, the earliest first. */
  due(until: string): Promise<StoredMeeting[]>;
  /**
   * Decides about a meeting whose time has come and makes that move, in one transaction: of two that try
   * to join it, one finds it scheduled. Undefined when `decide` moves nothing.
   */
  settle(id: string, decide: DecideStart): Promise<StoredMeeting | undefined>;
  /**
   * Closes what a service that stopped without warning left open, as `failed` and `lost`; returns them. A meeting
   * `goesOn` answers true for goes back to `joining`, reason `lost`: it is walked into again (PANT-4247).
   */
  closeAbandoned(
    goesOn?: (tx: Store, meeting: StoredMeeting, target: MeetingTarget | undefined) => Promise<boolean>,
    /** Meetings another Cardea on the same data is in now: they are not abandoned (PANT-4311). */
    elsewhere?: ReadonlySet<string>,
  ): Promise<StoredMeeting[]>;
  /**
   * Makes a meeting that is over to hold an imported chat (PANT-2758): origin `operator`, state `ended`
   * with reason `imported`, and no way in. Nothing joins it, and it is kept as long as any meeting that
   * is over (`meetings.keep_days`). `within` runs in the same transaction, before it commits. With `why`
   * `started_here` it is a meeting the operator started on this computer, to be captured (PANT-3740).
   */
  putImported(
    meeting: { title: string; startsAt: string; endsAt: string; platform: MeetingPlatform },
    within?: (tx: Store, id: string) => Promise<void>,
    why?: 'imported' | 'started_here',
  ): Promise<StoredMeeting>;
}

/** What `settle` found when it looked: the meeting as it is now, and what the receptionist is doing. */
export interface StartFacts {
  meeting: StoredMeeting;
  target: MeetingTarget | undefined;
  /** Other meetings of that day the receptionist already tried to join. */
  joined: number;
  /** It is in another meeting, or walking into one. */
  occupied: boolean;
  /** How many other meetings this receptionist is currently joining or in. */
  activeCount?: number;
}

export type DecideStart = (facts: StartFacts) => { to: MeetingStoreState; reason?: MeetingReason } | undefined;

/** The local calendar day of `time`, as the two instants it lies between. */
function dayOf(time: string): [string, string] {
  const start = new Date(time);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return [start.toISOString(), end.toISOString()];
}

async function readRow(db: Store, id: string): Promise<Row | undefined> {
  return db.get<Row>(`select ${COLUMNS} from meetings where id = ?`, [id]);
}

async function dayFrom(db: Store, meeting: { id?: string; startsAt: string }): Promise<PolicyDay> {
  const [from, until] = dayOf(meeting.startsAt);
  const own = meeting.id ?? '';
  const joins = await db.get<{ n: number }>(
    `select count(*) as n from meetings m where id <> ? and starts_at >= ? and starts_at < ?
       and (state in (${TAKES_TIME.map(() => '?').join(', ')})
         or exists (select 1 from meeting_states s where s.meeting_id = m.id and s.state = 'joining'))`,
    [own, from, until, ...TAKES_TIME],
  );
  const taken = await db.all<{ starts_at: string; ends_at: string }>(
    `select starts_at, ends_at from meetings where id <> ? and state in (${TAKES_TIME.map(() => '?').join(', ')})`,
    [own, ...TAKES_TIME],
  );
  return {
    joins: Number(joins?.n ?? 0),
    taken: taken.map((row) => ({ startsAt: Date.parse(row.starts_at), endsAt: Date.parse(row.ends_at) })),
  };
}

async function appendState(tx: Store, id: string, state: MeetingStoreState, reason: string | null, at: string) {
  await tx.run(
    `insert into meeting_states (meeting_id, idx, state, reason, at)
       values (?, (select count(*) from meeting_states where meeting_id = ?), ?, ?, ?)`,
    [id, id, state, reason, at],
  );
  if (!KEEPS_TARGET.includes(state)) await tx.run('delete from meeting_targets where meeting_id = ?', [id]);
}

async function writeTarget(
  tx: Store,
  id: string,
  { platform, target }: { platform: MeetingPlatform; target: MeetingTarget },
): Promise<void> {
  const { link, dialIn } = target;
  await tx.run('delete from meeting_targets where meeting_id = ?', [id]);
  await tx.run('delete from meeting_rooms where meeting_id = ?', [id]);
  if (link === undefined && dialIn === undefined) return;
  await tx.run('insert into meeting_targets (meeting_id, link, e164, digits) values (?, ?, ?, ?)', [
    id,
    link ?? null,
    dialIn?.e164 ?? null,
    dialIn?.digits ?? null,
  ]);
  for (const room of roomKeys(await ensureContactSalt(tx), platform, target))
    await tx.run('insert into meeting_rooms (meeting_id, room) values (?, ?)', [id, room]);
}

async function readTarget(db: Store, id: string): Promise<MeetingTarget | undefined> {
  const row = await db.get<{ link: string | null; e164: string | null; digits: string | null }>(
    'select link, e164, digits from meeting_targets where meeting_id = ?',
    [id],
  );
  if (row === undefined) return undefined;
  return {
    ...(row.link === null ? {} : { link: row.link }),
    ...(row.e164 === null || row.digits === null ? {} : { dialIn: { e164: row.e164, digits: row.digits } }),
  };
}

const sameTarget = (a: MeetingTarget | undefined, b: MeetingTarget): boolean =>
  a?.link === b.link && a?.dialIn?.e164 === b.dialIn?.e164 && a?.dialIn?.digits === b.dialIn?.digits;

export function createMeetingStore(db: Store, now: () => number = Date.now): MeetingStore {
  const stamp = () => new Date(now()).toISOString();

  const moveIn = async (
    tx: Store,
    id: string,
    to: MeetingStoreState,
    change: { reason?: MeetingReason; joinerId?: string; at?: string },
  ): Promise<StoredMeeting> => {
    const row = await readRow(tx, id);
    if (row === undefined) throw new Error('there is no such meeting');
    if (!MEETING_MOVES[row.state].includes(to)) throw new MeetingMoveError(row.state, to);
    const at = change.at ?? stamp();
    const reason = change.reason ?? null;
    const joiner = change.joinerId ?? row.joiner_id;
    // `settle` moved it to `joining` before a joiner was chosen: the first joiner is the same step.
    const first = change.joinerId !== undefined && row.joiner_id === null;
    const named = row.state === 'joining' && to === 'joining' && first;
    await tx.run('update meetings set state = ?, reason = ?, joiner_id = ?, updated_at = ? where id = ?', [
      to,
      reason,
      joiner,
      at,
      id,
    ]);
    if (!named) await appendState(tx, id, to, reason, at);
    return toMeeting({ ...row, state: to, reason, joiner_id: joiner });
  };

  const move: MeetingStore['move'] = (id, to, change, within) =>
    db.transaction(async (tx) => {
      const moved = await moveIn(tx, id, to, change);
      await within?.(tx);
      return moved;
    });

  return {
    move,
    async record(row) {
      await move(row.meetingId, row.state, {
        ...(row.reason === undefined ? {} : { reason: row.reason }),
        ...(row.joinerId === undefined ? {} : { joinerId: row.joinerId }),
        at: new Date(row.at).toISOString(),
      });
    },

    put: (given, decide, within) =>
      db.transaction(async (tx) => {
        const next = {
          ...given,
          originalStart: iso(given.originalStart),
          startsAt: iso(given.startsAt),
          endsAt: iso(given.endsAt),
        };
        const known = await tx.get<Row>(`select ${COLUMNS} from meetings where event_uid = ? and original_start = ?`, [
          next.eventUid,
          next.originalStart,
        ]);
        const at = stamp();
        const facts = [
          next.sequence,
          next.startsAt,
          next.endsAt,
          next.platform,
          wayInText(next.target),
          next.organiser ?? null,
          next.title ?? null,
          next.agenda?.join('\n') || null,
          next.otherAttendees ?? null,
          next.operatorAttends === true ? 1 : 0,
          next.operatorSign ?? null,
          at,
        ];
        if (known === undefined) {
          const id = newOpaqueId();
          const decision = decide(await dayFrom(tx, next));
          const state = decidedState(decision);
          await tx.run(
            `insert into meetings (id, origin, event_uid, original_start, state, reason, created_at,
               sequence, starts_at, ends_at, platform, way_in, organiser, title, agenda, other_attendees,
               operator_attends, operator_sign, updated_at)
               values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, next.origin, next.eventUid, next.originalStart, state, decision.reason, at, ...facts],
          );
          await writeTarget(tx, id, next);
          await appendState(tx, id, state, decision.reason, at);
          await within?.(tx, id);
          return { id, state };
        }

        const { id, state } = known;
        const open = state === 'held' || state === 'scheduled' || state === 'skipped';
        const back = state === 'cancelled' || (state === 'missed' && next.startsAt > known.starts_at);
        // Joined, declined or over: the calendar has nothing left to change.
        if (next.sequence < known.sequence || !(open || back)) return { id, state };
        // Taken back by the operator (PANT-3758): no calendar brings it back, only sending for it again.
        if (state === 'cancelled' && (await isWithdrawn(tx, id))) return { id, state };
        const decision = decide(await dayFrom(tx, { id, startsAt: next.startsAt }));
        const decided = decidedState(decision);
        if (back && decided !== 'held' && decided !== 'scheduled') return { id, state };
        const changed =
          known.starts_at !== next.startsAt ||
          known.ends_at !== next.endsAt ||
          known.organiser !== (next.organiser ?? null) ||
          known.platform !== next.platform ||
          known.way_in !== wayInText(next.target) ||
          (state !== 'skipped' && !sameTarget(await readTarget(tx, id), next.target));
        await tx.run(
          `update meetings set sequence = ?, starts_at = ?, ends_at = ?, platform = ?, way_in = ?,
             organiser = ?, title = ?, agenda = ?, other_attendees = ?, operator_attends = ?,
             operator_sign = ?, updated_at = ? where id = ?`,
          [...facts, id],
        );
        // Unchanged, the operator's approval stands, and one whose start went by is the scheduler's to
        // close. Only a cancelled one moves.
        const stands = (state === 'scheduled' && known.reason === 'operator') || decision.reason === 'too_late';
        // Asked and answered for another time, or another call (PANT-4256): both are asked anew.
        if (changed) await tx.run('delete from meeting_phone where meeting_id = ?', [id]);
        if (!changed && stands && decided !== 'cancelled') return { id, state };
        await writeTarget(tx, id, next);
        if (decided !== state) await moveIn(tx, id, decided, { reason: decision.reason, at });
        else if (known.reason !== decision.reason) {
          await tx.run('update meetings set reason = ? where id = ?', [decision.reason, id]);
          await appendState(tx, id, state, decision.reason, at);
        } else if (!KEEPS_TARGET.includes(state))
          await tx.run('delete from meeting_targets where meeting_id = ?', [id]);
        return { id, state: decided };
      }),

    async get(id) {
      const row = await readRow(db, id);
      return row === undefined ? undefined : toMeeting(row);
    },
    list: async (limit) =>
      (await db.all<Row>(`select ${COLUMNS} from meetings order by starts_at desc, id desc limit ?`, [limit])).map(
        toMeeting,
      ),
    history: (id) =>
      db.all<MeetingStateEntry>('select state, reason, at from meeting_states where meeting_id = ? order by idx', [id]),
    target: (id) => readTarget(db, id),
    day: (meeting) => dayFrom(db, { ...meeting, startsAt: iso(meeting.startsAt) }),

    invitations: async (from) =>
      (
        await db.all<Row>(`select ${COLUMNS} from meetings where origin = 'invitation' and ends_at > ?`, [iso(from)])
      ).map(toMeeting),
    due: async (until) =>
      (
        await db.all<Row>(
          `select ${COLUMNS} from meetings where state in ('held', 'scheduled') and starts_at <= ? order by starts_at, id`,
          [iso(until)],
        )
      ).map(toMeeting),

    settle: (id, decide) =>
      db.transaction(async (tx) => {
        const row = await readRow(tx, id);
        if (row === undefined) return undefined;
        const [from, until] = dayOf(row.starts_at);
        const joined = await tx.get<{ n: number }>(
          `select count(*) as n from meetings m where id <> ? and starts_at >= ? and starts_at < ?
             and exists (select 1 from meeting_states s where s.meeting_id = m.id and s.state = 'joining')`,
          [id, from, until],
        );
        const other = await tx.get<{ n: number }>(
          "select count(*) as n from meetings where id <> ? and state in ('joining', 'in_meeting')",
          [id],
        );
        const activeCount = Number(other?.n ?? 0);
        const move = decide({
          meeting: toMeeting(row),
          target: await readTarget(tx, id),
          joined: Number(joined?.n ?? 0),
          occupied: activeCount > 0,
          activeCount,
        });
        if (move === undefined) return undefined;
        return moveIn(tx, id, move.to, move.reason === undefined ? {} : { reason: move.reason });
      }),

    putImported: (meeting, within, why = 'imported') =>
      db.transaction(async (tx) => {
        const id = newOpaqueId();
        const at = stamp();
        const startsAt = iso(meeting.startsAt);
        const endsAt = iso(meeting.endsAt);
        await tx.run(
          `insert into meetings (id, origin, event_uid, original_start, state, reason, created_at, sequence,
             starts_at, ends_at, platform, way_in, title, operator_attends, updated_at)
             values (?, 'operator', ?, ?, 'ended', ?, ?, 0, ?, ?, ?, 'none', ?, 1, ?)`,
          [
            id,
            `${why === 'imported' ? 'chat-import' : 'started-here'}:${id}`,
            startsAt,
            why,
            at,
            startsAt,
            endsAt,
            meeting.platform,
            meeting.title,
            at,
          ],
        );
        await appendState(tx, id, 'ended', why, at);
        await within?.(tx, id);
        const row = await readRow(tx, id);
        if (row === undefined) throw new Error('the imported meeting was not stored');
        return toMeeting(row);
      }),

    closeAbandoned: (goesOn, elsewhere) =>
      db.transaction(async (tx) => {
        const rows = await tx.all<Row>(
          `select ${COLUMNS} from meetings where state in ('joining', 'in_meeting') order by starts_at, id`,
        );
        const closed: StoredMeeting[] = [];
        for (const row of rows) {
          if (elsewhere?.has(row.id) === true) continue;
          const again = (await goesOn?.(tx, toMeeting(row), await readTarget(tx, row.id))) === true;
          closed.push(await moveIn(tx, row.id, again ? 'joining' : 'failed', { reason: 'lost' }));
        }
        return closed;
      }),
  };
}

/** The meetings whose time ended before `cutoff` and that the receptionist is not in. */
const PAST = "ends_at < ? and state not in ('joining', 'in_meeting')";

export async function countPastMeetings(db: Store, cutoff: string): Promise<number> {
  return Number((await db.get<{ n: number }>(`select count(*) as n from meetings where ${PAST}`, [cutoff]))?.n ?? 0);
}

/** Deletes past meetings with their history and whatever is left of their way in. */
export async function purgePastMeetings(db: Store, cutoff: string): Promise<void> {
  await db.run(`delete from meetings where ${PAST}`, [cutoff]);
}

/** The meetings these addresses organised. Addresses are compared without case: this deletes, it trusts nobody. */
export async function organisedBy(db: Store, addresses: readonly string[]): Promise<string[]> {
  if (addresses.length === 0) return [];
  const rows = await db.all<{ id: string }>(
    'select id from meetings where lower(organiser) in (select lower(value) from json_each(?))',
    [JSON.stringify(addresses)],
  );
  return rows.map((row) => row.id);
}

/** Deletes meetings with their history and their way in. */
export async function deleteMeetings(db: Store, ids: readonly string[]): Promise<void> {
  await db.run('delete from meetings where id in (select value from json_each(?))', [JSON.stringify(ids)]);
}

/** Deletes every stored link and digit string: for the copy a backup makes. */
export async function deleteAllTargets(db: Store): Promise<void> {
  await db.run('delete from meeting_targets');
  await db.run('update meeting_transcripts set link = null');
}
