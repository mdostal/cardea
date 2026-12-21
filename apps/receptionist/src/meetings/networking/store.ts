// Where networking mode is kept (PANT-2766): the one module that reads and writes `meeting_networking`
// and `meeting_intro`. Holds meeting ids, room numbers and outcomes only.
import type { Store } from '../../store/sqlite.js';
import type { IntroOutcome } from './intro.js';

/** The mode a meeting is attended in. */
export const MEETING_MODES = ['standard', 'networking'] as const;
export type MeetingMode = (typeof MEETING_MODES)[number];

/** What is stored for a room: `invited` until the intro was asked for, posted or skipped. */
export type StoredIntroOutcome = 'invited' | IntroOutcome;

export interface IntroRoom {
  room: number;
  outcome: StoredIntroOutcome;
  at: string;
}

export interface MeetingNetworkingStore {
  mode(meetingId: string): Promise<MeetingMode>;
  setMode(meetingId: string, mode: MeetingMode): Promise<void>;
  /** True the first time for this meeting and room, false ever after. */
  claim(meetingId: string, room: number): Promise<boolean>;
  record(meetingId: string, room: number, outcome: IntroOutcome): Promise<void>;
  /** The rooms of one meeting in which the room was invited, in order. */
  rooms(meetingId: string): Promise<IntroRoom[]>;
}

export function createMeetingNetworkingStore(db: Store, now: () => number = Date.now): MeetingNetworkingStore {
  const stamp = () => new Date(now()).toISOString();
  return {
    async mode(meetingId) {
      const row = await db.get<{ meeting_id: string }>(
        'select meeting_id from meeting_networking where meeting_id = ?',
        [meetingId],
      );
      return row === undefined ? 'standard' : 'networking';
    },
    async setMode(meetingId, mode) {
      if (mode === 'networking') {
        await db.run(
          'insert into meeting_networking (meeting_id, set_at) values (?, ?) on conflict (meeting_id) do nothing',
          [meetingId, stamp()],
        );
      } else {
        await db.run('delete from meeting_networking where meeting_id = ?', [meetingId]);
      }
    },
    async claim(meetingId, room) {
      const stored = await db.run(
        `insert into meeting_intro (meeting_id, room, outcome, at) values (?, ?, 'invited', ?)
           on conflict (meeting_id, room) do nothing`,
        [meetingId, room, stamp()],
      );
      return stored.changes > 0;
    },
    async record(meetingId, room, outcome) {
      await db.run('update meeting_intro set outcome = ?, at = ? where meeting_id = ? and room = ?', [
        outcome,
        stamp(),
        meetingId,
        room,
      ]);
    },
    async rooms(meetingId) {
      const rows = await db.all<{ room: number; outcome: StoredIntroOutcome; at: string }>(
        'select room, outcome, at from meeting_intro where meeting_id = ? order by room',
        [meetingId],
      );
      return rows.map((row) => ({ room: Number(row.room), outcome: row.outcome, at: row.at }));
    },
  };
}
