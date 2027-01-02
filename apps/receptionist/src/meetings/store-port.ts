// The meeting store port: what the runner writes at each
// change of a meeting run. Here is the in-memory implementation for tests;
// the real one is in the store. A row holds ids, enums and a time only.
import type { JoinFailure, JoinRefusal, LeaveReason } from '../contracts/meeting.js';

/** The stored states the runner writes. `waiting` and `operator_asked` are events only, never stored. */
export type StoredMeetingRunState = 'joining' | 'in_meeting' | 'ended' | 'failed';

export interface MeetingStoreRow {
  scopeId: string;
  meetingId: string;
  state: StoredMeetingRunState;
  joinerId?: string;
  reason?: JoinRefusal | JoinFailure | LeaveReason;
  /** Milliseconds since the epoch, from the runner's clock. */
  at: number;
}

export interface MeetingStorePort {
  record(row: MeetingStoreRow): Promise<void>;
}

/** The in-memory store of the tests: every row, in order. */
export interface MemoryMeetingStore extends MeetingStorePort {
  readonly rows: readonly MeetingStoreRow[];
  /** The last row of one meeting. */
  latest(meetingId: string): MeetingStoreRow | undefined;
}

export function createMemoryMeetingStore(): MemoryMeetingStore {
  const rows: MeetingStoreRow[] = [];
  return {
    rows,
    async record(row) {
      rows.push({ ...row });
    },
    latest: (meetingId) => rows.filter((row) => row.meetingId === meetingId).at(-1),
  };
}
