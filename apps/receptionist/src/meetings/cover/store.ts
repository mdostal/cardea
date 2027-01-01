// Where one meeting's own cover setting is kept (s19): the one module that reads and writes
// `meeting_cover`. Holds a meeting id, a mode and a number of minutes only.
import type { CoverMode } from '../../settings/schema.js';
import type { Store } from '../../store/sqlite.js';

/** One meeting's own cover setting; a part left out follows the role. */
export interface MeetingCoverOverride {
  mode?: CoverMode;
  after_minutes?: number;
}

export interface MeetingCoverStore {
  get(meetingId: string): Promise<MeetingCoverOverride>;
  /** Stores the override; an empty one deletes the row, so the meeting follows its role again. */
  set(meetingId: string, override: MeetingCoverOverride): Promise<void>;
}

/** One meeting's own cover setting, read alone. */
export async function readMeetingCover(db: Pick<Store, 'get'>, meetingId: string): Promise<MeetingCoverOverride> {
  const row = await db.get<{ mode: CoverMode | null; after_minutes: number | null }>(
    'select mode, after_minutes from meeting_cover where meeting_id = ?',
    [meetingId],
  );
  if (row === undefined) return {};
  return {
    ...(row.mode === null ? {} : { mode: row.mode }),
    ...(row.after_minutes === null ? {} : { after_minutes: Number(row.after_minutes) }),
  };
}

export function createMeetingCoverStore(db: Store, now: () => number = Date.now): MeetingCoverStore {
  return {
    get: (meetingId) => readMeetingCover(db, meetingId),
    async set(meetingId, { mode, after_minutes }) {
      if (mode === undefined && after_minutes === undefined) {
        await db.run('delete from meeting_cover where meeting_id = ?', [meetingId]);
        return;
      }
      await db.run(
        `insert into meeting_cover (meeting_id, mode, after_minutes, set_at) values (?, ?, ?, ?)
           on conflict (meeting_id) do update set mode = excluded.mode, after_minutes = excluded.after_minutes,
             set_at = excluded.set_at`,
        [meetingId, mode ?? null, after_minutes ?? null, new Date(now()).toISOString()],
      );
    },
  };
}
