// What is stored about a meeting joined by its phone number (PANT-4256): whether the operator let it take the last call
// the phone account holds, and the phone company's ids of its calls while it runs, so that a service that was killed
// ends the old call before it dials again.
import type { Store } from '../store/sqlite.js';

/** The operator's yes, for this one meeting. */
export async function allowLastCall(db: Store, meetingId: string, now: number): Promise<void> {
  await db.run(
    `insert into meeting_phone (meeting_id, last_call_at) values (?, ?)
       on conflict (meeting_id) do update set last_call_at = excluded.last_call_at`,
    [meetingId, new Date(now).toISOString()],
  );
}

export const lastCallAllowed = async (db: Store, meetingId: string): Promise<boolean> =>
  (await db.get('select 1 from meeting_phone where meeting_id = ? and last_call_at is not null', [meetingId])) !==
  undefined;

export interface Asked {
  startsAt: string;
  endsAt: string;
}

/** The meetings that wait for the operator's yes to the last call and that they were not told about: each once. */
export function takeAsked(db: Store, now: number): Promise<Asked[]> {
  const at = new Date(now).toISOString();
  return db.transaction(async (tx) => {
    const rows = await tx.all<{ id: string; starts_at: string; ends_at: string }>(
      `select m.id, m.starts_at, m.ends_at from meetings m left join meeting_phone p on p.meeting_id = m.id
        where m.state = 'held' and m.reason = 'no_line_free' and p.told_at is null and m.starts_at > ?
        order by m.starts_at, m.id`,
      [at],
    );
    for (const { id } of rows) {
      await tx.run(
        `insert into meeting_phone (meeting_id, told_at) values (?, ?)
           on conflict (meeting_id) do update set told_at = excluded.told_at`,
        [id, at],
      );
    }
    return rows.map(({ starts_at, ends_at }) => ({ startsAt: starts_at, endsAt: ends_at }));
  });
}

const when = ({ startsAt, endsAt }: Asked, timeZone: string): string => {
  const time = { timeZone, hour: 'numeric', minute: '2-digit' } as const;
  const from = new Intl.DateTimeFormat('en-US', { ...time, weekday: 'long', month: 'long', day: 'numeric' });
  return `${from.format(new Date(startsAt))} to ${new Intl.DateTimeFormat('en-US', time).format(new Date(endsAt))}`;
};

/** What the operator is told of them. Nothing of the calendar is in it: a notice may go where others read. */
export const askedText = (meetings: readonly Asked[], timeZone: string): string =>
  [
    'I can only join by phone, and that would take the last call your phone account holds:',
    ...meetings.map((one) => `- ${when(one, timeZone)}`),
    'Whoever calls you during that time gets no ring, and I do not hear of them. To send me all the same, open Meetings in Cardea and approve it there. Otherwise I stay out.',
  ].join('\n');

/** And of one it could not join in the end. */
export const noLineText = (meeting: Asked, timeZone: string): string =>
  `I did not join your meeting of ${when(meeting, timeZone)}: your phone account had no call free for it. Send me again from Meetings in Cardea when a line is free.`;

export async function noteCall(db: Store, meetingId: string, callId: string, now: number): Promise<void> {
  await db.run(
    'insert into meeting_phone_calls (call_id, meeting_id, placed_at) values (?, ?, ?) on conflict (call_id) do nothing',
    [callId, meetingId, new Date(now).toISOString()],
  );
}

/** The calls of this meeting are over. */
export async function clearCalls(db: Store, meetingId: string): Promise<void> {
  await db.run('delete from meeting_phone_calls where meeting_id = ?', [meetingId]);
}

/** The calls an earlier run of the service left, the oldest first; not those another Cardea holds now (PANT-4311). */
export const openCalls = async (db: Store, elsewhere?: ReadonlySet<string>): Promise<string[]> =>
  (
    await db.all<{ call_id: string; meeting_id: string }>(
      'select call_id, meeting_id from meeting_phone_calls order by placed_at, rowid',
    )
  ).flatMap(({ call_id, meeting_id }) => (elsewhere?.has(meeting_id) === true ? [] : [call_id]));

/** The meetings an earlier run of the service had called. */
export const calledMeetings = async (db: Store): Promise<Set<string>> =>
  new Set(
    (await db.all<{ meeting_id: string }>('select distinct meeting_id from meeting_phone_calls')).map(
      ({ meeting_id }) => meeting_id,
    ),
  );

export async function forgetCall(db: Store, callId: string): Promise<void> {
  await db.run('delete from meeting_phone_calls where call_id = ?', [callId]);
}
