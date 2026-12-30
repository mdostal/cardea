// What is stored about a meeting joined by its phone number (PANT-4256): whether the operator let it take the last call
// the phone account holds, and the phone company's ids of its calls while it runs, so that a service that was killed
// ends the old call before it dials again.
import type { Store } from '../store/sqlite.js';

/** The operator's yes, for this one meeting. */
export async function allowLastCall(db: Store, meetingId: string, now: number): Promise<void> {
  await db.run(
    'insert into meeting_phone (meeting_id, last_call_at) values (?, ?) on conflict (meeting_id) do nothing',
    [meetingId, new Date(now).toISOString()],
  );
}

export const lastCallAllowed = async (db: Store, meetingId: string): Promise<boolean> =>
  (await db.get('select 1 from meeting_phone where meeting_id = ?', [meetingId])) !== undefined;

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

/** The calls an earlier run of the service left, the oldest first. */
export const openCalls = async (db: Store): Promise<string[]> =>
  (await db.all<{ call_id: string }>('select call_id from meeting_phone_calls order by placed_at, rowid')).map(
    ({ call_id }) => call_id,
  );

export async function forgetCall(db: Store, callId: string): Promise<void> {
  await db.run('delete from meeting_phone_calls where call_id = ?', [callId]);
}
