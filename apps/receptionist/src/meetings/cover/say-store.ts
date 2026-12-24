// What the operator said ahead of time about one meeting (s19-ask-first, `meetings.cover.say`): the one
// module that reads and writes `meeting_cover_say`. Holds a meeting id and one word only.
import type { Store } from '../../store/sqlite.js';
import type { CoverSay } from './ask.js';

export interface MeetingCoverSayStore {
  get(meetingId: string): Promise<CoverSay | undefined>;
  /** Stores the word; a later one replaces the earlier one. */
  set(meetingId: string, say: CoverSay): Promise<void>;
}

export function createMeetingCoverSayStore(db: Store, now: () => number = Date.now): MeetingCoverSayStore {
  return {
    async get(meetingId) {
      const row = await db.get<{ say: CoverSay }>('select say from meeting_cover_say where meeting_id = ?', [
        meetingId,
      ]);
      return row?.say;
    },
    async set(meetingId, say) {
      await db.run(
        `insert into meeting_cover_say (meeting_id, say, said_at) values (?, ?, ?)
           on conflict (meeting_id) do update set say = excluded.say, said_at = excluded.said_at`,
        [meetingId, say, new Date(now()).toISOString()],
      );
    },
  };
}
