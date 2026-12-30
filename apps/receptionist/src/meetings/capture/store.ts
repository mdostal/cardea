// Where local capture is kept (PANT-2762): the one module that reads and writes `meeting_captures` and
// `meeting_capture_segments`. A capture row is written with its notice before any track is opened, so
// the notice always comes before the first sample. Names and text are outside text: stored as text,
// never interpreted here, never logged.
import { newOpaqueId } from '../../log/audit.js';
import type { Store } from '../../store/sqlite.js';
import type { CapturedSegment, CaptureNotice, CaptureStopReason, CaptureTrack, CaptureTrackSet } from './types.js';

export interface StoredCapture {
  id: string;
  meetingId: string;
  tracks: CaptureTrackSet;
  source: string;
  notice: CaptureNotice | null;
  noticeAt: string | null;
  startedAt: string;
  stoppedAt: string | null;
  stopReason: CaptureStopReason | null;
  audioKept: boolean;
}

export interface StoredSegment {
  seq: number;
  track: CaptureTrack;
  speaker: 'operator' | 'unknown' | 'named';
  name: string | null;
  at: string;
  text: string;
}

interface CaptureRow {
  id: string;
  meeting_id: string;
  tracks: CaptureTrackSet;
  source: string;
  notice: CaptureNotice | null;
  notice_at: string | null;
  started_at: string;
  stopped_at: string | null;
  stop_reason: CaptureStopReason | null;
  audio_kept: number;
}

const toCapture = (row: CaptureRow): StoredCapture => ({
  id: row.id,
  meetingId: row.meeting_id,
  tracks: row.tracks,
  source: row.source,
  notice: row.notice,
  noticeAt: row.notice_at,
  startedAt: row.started_at,
  stoppedAt: row.stopped_at,
  stopReason: row.stop_reason,
  audioKept: Number(row.audio_kept) === 1,
});

const COLUMNS = 'id, meeting_id, tracks, source, notice, notice_at, started_at, stopped_at, stop_reason, audio_kept';

export interface MeetingCaptureStore {
  /** Records a start: its notice (given at `noticeAt`) is in the row before any track opens. */
  begin(start: {
    meetingId: string;
    tracks: CaptureTrackSet;
    source: string;
    notice?: CaptureNotice;
    noticeAt?: string;
    audioKept: boolean;
  }): Promise<StoredCapture>;
  /** Records a stop once; a second stop of the same capture changes nothing. */
  end(id: string, reason: CaptureStopReason, at?: string): Promise<boolean>;
  /**
   * The captures a service that was killed left without a stop (PANT-4247), oldest first, each with the last moment
   * it heard anything.
   */
  cutOff(): Promise<{ id: string; lastAt: string }[]>;
  /** Ends one of them as `service_stopped`, at that moment. */
  endCutOff(id: string, lastAt: string): Promise<void>;
  /** Marks the captures of a meeting that have no stop, and are not `running`, as stopped for `reason`. */
  endOrphans(meetingId: string, reason: CaptureStopReason, running?: string): Promise<number>;
  /** The sound could not be kept after all. */
  noSound(id: string): Promise<void>;
  /** Records an objection or a removal on a capture that had stopped already. */
  markObjection(id: string, reason: 'objection' | 'removed'): Promise<void>;
  addSegment(captureId: string, meetingId: string, segment: CapturedSegment): Promise<void>;
  latest(meetingId: string): Promise<StoredCapture | undefined>;
  /** Whether an objection or a removal was recorded on this meeting: room audio stays off on it. */
  objected(meetingId: string): Promise<CaptureStopReason | undefined>;
  segments(meetingId: string, page: { limit: number }): Promise<StoredSegment[]>;
  /** Every segment of one capture, in the order heard (PANT-3660). */
  captureSegments(captureId: string): Promise<StoredSegment[]>;
  segmentCount(meetingId: string): Promise<number>;
}

export function createMeetingCaptureStore(db: Store, now: () => number = Date.now): MeetingCaptureStore {
  return {
    async begin(start) {
      const at = new Date(now()).toISOString();
      const row: CaptureRow = {
        id: newOpaqueId(),
        meeting_id: start.meetingId,
        tracks: start.tracks,
        source: start.source,
        notice: start.notice ?? null,
        notice_at: start.notice === undefined ? null : (start.noticeAt ?? at),
        started_at: at,
        stopped_at: null,
        stop_reason: null,
        audio_kept: start.audioKept ? 1 : 0,
      };
      await db.run(`insert into meeting_captures (${COLUMNS}, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        row.id,
        row.meeting_id,
        row.tracks,
        row.source,
        row.notice,
        row.notice_at,
        row.started_at,
        row.stopped_at,
        row.stop_reason,
        row.audio_kept,
        at,
      ]);
      return toCapture(row);
    },
    async end(id, reason, at = new Date(now()).toISOString()) {
      const done = await db.run(
        'update meeting_captures set stopped_at = ?, stop_reason = ? where id = ? and stopped_at is null',
        [at, reason, id],
      );
      return done.changes > 0;
    },
    cutOff: () =>
      db.all<{ id: string; lastAt: string }>(
        `select id, coalesce((select max(at) from meeting_capture_segments where capture_id = c.id), started_at) as lastAt
           from meeting_captures c where stopped_at is null order by started_at, rowid`,
      ),
    async endCutOff(id, lastAt) {
      await db.run(
        "update meeting_captures set stopped_at = ?, stop_reason = coalesce(stop_reason, 'service_stopped') where id = ? and stopped_at is null",
        [lastAt, id],
      );
    },
    async endOrphans(meetingId, reason, running) {
      const at = new Date(now()).toISOString();
      const done = await db.run(
        `update meeting_captures set stopped_at = ?, stop_reason = ?
           where meeting_id = ? and stopped_at is null and id is not ?`,
        [at, reason, meetingId, running ?? null],
      );
      return done.changes;
    },
    async noSound(id) {
      await db.run('update meeting_captures set audio_kept = 0 where id = ?', [id]);
    },
    async markObjection(id, reason) {
      await db.run('update meeting_captures set stop_reason = ? where id = ?', [reason, id]);
    },
    async addSegment(captureId, meetingId, segment) {
      await db.transaction(async (tx) => {
        const last = await tx.get<{ seq: number | null }>(
          'select max(seq) as seq from meeting_capture_segments where capture_id = ?',
          [captureId],
        );
        await tx.run(
          `insert into meeting_capture_segments (id, capture_id, meeting_id, seq, track, speaker, name, at, text)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newOpaqueId(),
            captureId,
            meetingId,
            Number(last?.seq ?? 0) + 1,
            segment.track,
            segment.who.speaker,
            segment.who.speaker === 'named' ? segment.who.name : null,
            segment.at,
            segment.text,
          ],
        );
      });
    },
    async latest(meetingId) {
      const row = await db.get<CaptureRow>(
        `select ${COLUMNS} from meeting_captures where meeting_id = ? order by started_at desc, rowid desc limit 1`,
        [meetingId],
      );
      return row === undefined ? undefined : toCapture(row);
    },
    async objected(meetingId) {
      const row = await db.get<{ stop_reason: CaptureStopReason }>(
        `select stop_reason from meeting_captures
           where meeting_id = ? and stop_reason in ('objection', 'removed') order by stopped_at limit 1`,
        [meetingId],
      );
      return row?.stop_reason;
    },
    async segments(meetingId, { limit }) {
      const rows = await db.all<StoredSegment>(
        `select seq, track, speaker, name, at, text from meeting_capture_segments
           where meeting_id = ? order by at desc, rowid desc limit ?`,
        [meetingId, limit],
      );
      return rows.reverse().map((row) => ({ ...row, seq: Number(row.seq) }));
    },
    async captureSegments(captureId) {
      const rows = await db.all<StoredSegment>(
        `select seq, track, speaker, name, at, text from meeting_capture_segments
           where capture_id = ? order by seq, rowid`,
        [captureId],
      );
      return rows.map((row) => ({ ...row, seq: Number(row.seq) }));
    },
    async segmentCount(meetingId) {
      const row = await db.get<{ n: number }>(
        'select count(*) as n from meeting_capture_segments where meeting_id = ?',
        [meetingId],
      );
      return Number(row?.n ?? 0);
    },
  };
}
