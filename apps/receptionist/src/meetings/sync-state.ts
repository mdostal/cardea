// How the last reads of one receptionist's calendar went (j3-invite-auto-join). Kept in its own file,
// so `cardea doctor` and `cardea status` show it from any process. Times and a fixed reason only: no
// address, no answer of the calendar service, nothing of an event.
import type { DoctorFinding } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarErrorReasonSchema, CalendarReadError } from '../contracts/calendar.js';
import type { Store } from '../store/sqlite.js';

const KEY = 'calendar_sync';

/** Why a calendar could not be read; `unavailable` is an adapter that did not start. */
export const SyncFailureSchema = z.enum([...CalendarErrorReasonSchema.options, 'unavailable']);
export type SyncFailure = z.infer<typeof SyncFailureSchema>;

const StateSchema = z.object({
  /** The last read that worked. */
  readAt: z.string().nullable(),
  /** Set while reads fail: since when, and why the last one did. */
  failing: z.object({ since: z.string(), reason: SyncFailureSchema }).nullable(),
});
export type CalendarSyncState = z.infer<typeof StateSchema>;

/** What is known of the reads so far; undefined for a calendar that was never read. */
export async function readSyncState(store: Store): Promise<CalendarSyncState | undefined> {
  const row = await store.get<{ value: string }>('select value from meta where key = ?', [KEY]);
  if (row === undefined) return undefined;
  try {
    return StateSchema.parse(JSON.parse(row.value));
  } catch {
    return undefined;
  }
}

export async function writeSyncState(store: Store, state: CalendarSyncState | undefined): Promise<void> {
  if (state === undefined) {
    await store.run('delete from meta where key = ?', [KEY]);
    return;
  }
  await store.run(
    'insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
    [KEY, JSON.stringify(state)],
  );
}

/** One sentence in Cardea's own words. */
export const syncFailureText = (reason: SyncFailure): string =>
  reason === 'unavailable' ? 'The calendar adapter could not be started.' : new CalendarReadError(reason).message;

/** What `doctor` says of a calendar that cannot be read; nothing while it can. */
export function calendarSyncFinding(slug: string, state: CalendarSyncState | undefined): DoctorFinding | undefined {
  if (state?.failing == null) return undefined;
  const { since, reason } = state.failing;
  return {
    level: 'fail',
    message:
      `${slug}: calendar: not read since ${since} (${reason}). ${syncFailureText(reason)} ` +
      'Meetings it already knows are still joined; new, moved and cancelled ones are not seen.',
    fix:
      reason === 'unauthorised'
        ? `Run cardea settings wizard ${slug} calendar to give Cardea access again. An account with an app password may need a new one first.`
        : `Check the calendar, then run cardea meetings sync ${slug}; to enter its address again, run cardea settings wizard ${slug} calendar.`,
  };
}
