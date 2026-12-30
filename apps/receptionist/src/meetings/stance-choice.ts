// Which way it is in one meeting, and who chose that (PANT-4301): listen only, take part, run the meeting or decide.
// The meeting's own choice comes first, then its calendar's, then the receptionist's (`meetings.stance`). Between the
// last two stands "just take notes", said when it was sent there: a meeting of "Take notes in my meetings", or a join
// by hand with --notes. Where the operator is in the meeting themselves, or expected (./operator-there.ts), it only
// listens instead of the receptionist's own choice (PANT-4525). This is the one module that reads and writes `meeting_stance` and `calendar_stance`. They hold
// no word of any meeting; a calendar's id is often an address, so it stays out of logs and audit rows.
import type { MeetingSettings } from '../settings/schema.js';
import type { Store } from '../store/sqlite.js';
import { STANCE_SETTINGS, type StanceSetting } from './behaviour/stance.js';
import { effectiveCover } from './cover/settings.js';
import { readMeetingCover } from './cover/store.js';
import { listensForOperator, type OperatorThere, readOperatorThere } from './operator-there.js';

export { STANCE_SETTINGS };

/** What was chosen for one meeting or one calendar; a part left out follows what comes after it. */
export interface StanceChoice {
  stance?: StanceSetting;
  /** Only listening: whether it answers when it is spoken to by name. */
  answersToName?: boolean;
}

export type StanceFrom = 'meeting' | 'calendar' | 'notes' | 'operator' | 'receptionist';

export interface EffectiveStance {
  stance: StanceSetting;
  stanceFrom: StanceFrom;
  answersToName: boolean;
  answersFrom: Exclude<StanceFrom, 'notes' | 'operator'>;
  /** It holds back because the operator is there (PANT-4528): `meetings.with_operator` is `polite`. */
  polite?: true;
  /** For one meeting: whether the operator is there themselves. */
  operator?: OperatorThere;
  /** They said they would not be there: a name on a tile is no proof of them then. */
  operatorAway?: boolean;
}

export type StanceOwner = { meetingId: string } | { calendar: string };

const placeOf = (owner: StanceOwner) =>
  'meetingId' in owner
    ? { table: 'meeting_stance', key: 'meeting_id', id: owner.meetingId }
    : { table: 'calendar_stance', key: 'calendar', id: owner.calendar };

interface Row {
  stance: StanceSetting | null;
  answer_to_name: number | null;
}

const choiceOf = (row: Row | undefined): StanceChoice => ({
  ...(row?.stance == null ? {} : { stance: row.stance }),
  ...(row?.answer_to_name == null ? {} : { answersToName: Number(row.answer_to_name) === 1 }),
});

export async function readStanceChoice(db: Pick<Store, 'get'>, owner: StanceOwner): Promise<StanceChoice> {
  const { table, key, id } = placeOf(owner);
  return choiceOf(await db.get<Row>(`select stance, answer_to_name from ${table} where ${key} = ?`, [id]));
}

/** Stores a choice; an empty one deletes the row, so what comes after it holds again. */
export async function writeStanceChoice(tx: Store, owner: StanceOwner, choice: StanceChoice, now: number) {
  const { table, key, id } = placeOf(owner);
  if (choice.stance === undefined && choice.answersToName === undefined) {
    await tx.run(`delete from ${table} where ${key} = ?`, [id]);
    return;
  }
  await tx.run(
    `insert into ${table} (${key}, stance, answer_to_name, updated_at) values (?, ?, ?, ?)
       on conflict (${key}) do update set stance = excluded.stance, answer_to_name = excluded.answer_to_name,
         updated_at = excluded.updated_at`,
    [
      id,
      choice.stance ?? null,
      choice.answersToName === undefined ? null : Number(choice.answersToName),
      new Date(now).toISOString(),
    ],
  );
}

/** It is sent there just to take notes: one of the operator's own meetings, or a running one joined with --notes. */
export async function sentForNotes(db: Pick<Store, 'get'>, meetingId: string): Promise<boolean> {
  const row = await db.get(
    `select 1 as found from meeting_notes_for where meeting_id = ?1
       union all select 1 from meeting_runs where meeting_id = ?1 and purpose = 'notes' limit 1`,
    [meetingId],
  );
  return row !== undefined;
}

/** The operator's calendar a stored meeting was read from; undefined for any other meeting. */
async function calendarOf(db: Pick<Store, 'get'>, meetingId: string): Promise<string | undefined> {
  const row = await db.get<{ calendar: string }>(
    `select calendar from meeting_notes_for where meeting_id = ?1
       union all select calendar from meeting_sent_for where meeting_id = ?1 and withdrawn = 0 and calendar is not null
       limit 1`,
    [meetingId],
  );
  return row?.calendar;
}

/** What the receptionist's settings say about it. */
export type StanceRole = Pick<
  MeetingSettings,
  'stance' | 'answer_to_name' | 'with_operator' | 'cover' | 'invite_address' | 'operator_address'
>;

/** Whether it only listens there because of the operator. Cover for me has its own rules about a late operator. */
async function withOperator(
  db: Pick<Store, 'get'>,
  role: StanceRole,
  meetingId: string,
): Promise<{ operator: OperatorThere; operatorAway: boolean; quieter: boolean }> {
  const { there, own, saidAway } = await readOperatorThere(db, role, meetingId);
  const covers = effectiveCover(role.cover, await readMeetingCover(db, meetingId)).mode === 'cover';
  return {
    operator: there,
    operatorAway: saidAway,
    quieter: role.with_operator !== 'take_part' && !covers && listensForOperator(there, own),
  };
}

/** How it is in a meeting, or in any meeting when none is named. `notes`: it was sent there just to take notes. */
export async function effectiveStance(
  db: Pick<Store, 'get'>,
  role: StanceRole,
  meeting?: { id: string; notes: boolean },
): Promise<EffectiveStance> {
  const calendar = meeting === undefined ? undefined : await calendarOf(db, meeting.id);
  const own = meeting === undefined ? {} : await readStanceChoice(db, { meetingId: meeting.id });
  const theirs = calendar === undefined ? {} : await readStanceChoice(db, { calendar });
  const self = meeting === undefined ? undefined : await withOperator(db, role, meeting.id);
  // A receptionist that never answers, or that only listens anywhere, says no more because the operator is there.
  const answers = own.answersToName ?? theirs.answersToName ?? role.answer_to_name;
  const polite = role.with_operator === 'polite' && role.stance !== 'notes' && answers;
  const besideThem: [StanceSetting, StanceFrom] = [polite ? 'meeting' : 'notes', 'operator'];
  const [stance, stanceFrom]: [StanceSetting, StanceFrom] =
    // "Decide for me" is decided by who is there.
    self?.quieter && (own.stance ?? theirs.stance) === 'auto'
      ? besideThem
      : own.stance !== undefined
        ? [own.stance, 'meeting']
        : theirs.stance !== undefined
          ? [theirs.stance, 'calendar']
          : meeting?.notes === true
            ? ['notes', 'notes']
            : self?.quieter
              ? besideThem
              : [role.stance, 'receptionist'];
  const [answersToName, answersFrom]: [boolean, EffectiveStance['answersFrom']] =
    own.answersToName !== undefined
      ? [own.answersToName, 'meeting']
      : theirs.answersToName !== undefined
        ? [theirs.answersToName, 'calendar']
        : [role.answer_to_name, 'receptionist'];
  return {
    stance,
    stanceFrom,
    ...(stanceFrom === 'operator' && polite ? { polite: true as const } : {}),
    answersToName,
    answersFrom,
    ...(self === undefined ? {} : { operator: self.operator, operatorAway: self.operatorAway }),
  };
}
