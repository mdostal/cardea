// What a service that was killed left of its meetings (PANT-4247, s42-nothing-lost), read once at the next start and
// before anything is joined.
//
// - The words on disk become the meeting's call, so its notes are written like any other's. The call says from where
//   on Cardea was out of it.
// - A meeting Cardea was in may be walked into again, and then stays that one call. Only while the meeting is within
//   its planned time and nobody wanted Cardea out: the operator did not end or take it over, nobody sent it away and
//   nobody said "stop recording". Everything else is closed as `failed` and `lost`, as before.
import { recordCall } from '../calls/sqlite-store.js';
import type { LocalRecordings } from '../recording/local-recordings.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import type { Quiet } from './behaviour/behaviour.js';
import { type QuietRow, quietOf, type RunPurpose, type Silenced } from './live-transcript.js';
import { meetingSoundNote } from './sound.js';
import type { MeetingTarget, StoredMeeting } from './store.js';

/** How often one meeting is walked into again: a meeting that takes the service down is left alone after this. */
export const MOST_RESTARTS = 3;

interface LiveRow {
  call_id: string;
  meeting_id: string;
  contact_id: string;
  started_at: string;
  channel_id: string;
  runtime_id: string;
  model_id: string;
  rules_hash: string;
  continues: string | null;
  stopped_at_turn: number | null;
}

interface LineRow {
  idx: number;
  role: 'party' | 'assistant' | 'operator';
  text: string;
  speaker: string | null;
  at_ms: number;
}

/** The meeting a start goes back to, and what it goes on with. */
export interface Resumed {
  meeting: StoredMeeting;
  target: MeetingTarget;
  purpose: RunPurpose;
  /** The call its words so far are in; undefined when it was still at the door. */
  continues?: string;
  silenced?: Silenced;
  /** It only listened at some time in this meeting (PANT-4301). */
  listened?: true;
  /** The people there were told that the sound is recorded (PANT-4311). */
  toldSound?: true;
  /** It was told to be quiet, and that is not over (PANT-4524). */
  quiet?: Quiet;
  /** Somebody who may not tell it that was told so. */
  sentOn?: true;
  /** A call into it was up, or had been: dialled again it takes nothing that a caller had (PANT-4256). */
  heldCall?: boolean;
}

/**
 * Writes the words of every meeting that was running as its call, in the order they were said, and returns the last
 * call of each meeting. One that cannot be written is left where it is for the next start.
 */
export async function storeUnfinished(
  store: ReceptionistStore,
  warn: (error: unknown, message: string) => void,
  recordings?: LocalRecordings,
  /** Meetings another Cardea on the same data is in now: their words are still being written there (PANT-4311). */
  elsewhere?: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const calls = new Map<string, string>();
  const rows = await store.all<LiveRow>('select * from meeting_live order by started_at, rowid');
  for (const row of rows) {
    if (elsewhere?.has(row.meeting_id) === true) continue;
    try {
      const lines = await store.all<LineRow>(
        'select idx, role, text, speaker, at_ms from meeting_live_lines where call_id = ? order by idx',
        [row.call_id],
      );
      // The service can be killed between hearing the request and writing that it stopped.
      const asked = lines.findIndex((line) => line.role === 'party' && detectStopRequest(line.text));
      // A part that began after it had stopped has no turn at which it did.
      const run = await store.get<{ silenced: Silenced | null }>(
        'select silenced from meeting_runs where meeting_id = ?',
        [row.meeting_id],
      );
      const stoppedAt =
        row.stopped_at_turn ??
        (asked >= 0 ? (lines[asked]?.idx ?? 0) + 1 : run?.silenced != null ? lines.length : null);
      if (row.stopped_at_turn === null && asked >= 0) {
        await store.run("update meeting_runs set silenced = 'caller' where meeting_id = ?", [row.meeting_id]);
      }
      const lastMs = lines.at(-1)?.at_ms ?? 0;
      const note = meetingSoundNote(store, row.meeting_id);
      let sound = await note.read();
      if (sound !== undefined && stoppedAt !== null) {
        // It can be killed between hearing the request and deleting the sound, too.
        recordings?.delete(sound.id);
        await note.gone(sound.id);
      }
      if (stoppedAt !== null || (sound !== undefined && recordings?.has(sound.id) !== true)) sound = undefined;
      await recordCall(store, {
        callId: row.call_id,
        contactId: row.contact_id,
        outcome: { kind: 'ended', why: 'our_failure' },
        // Nobody knows when the service stopped: the last words are the last it knew of the meeting.
        endedAt: new Date(Date.parse(row.started_at) + lastMs).toISOString(),
        facts: {
          startedAt: row.started_at,
          channelId: row.channel_id,
          runtimeId: row.runtime_id,
          modelId: row.model_id,
          rulesHash: row.rules_hash,
          counters: {},
          recordingState: stoppedAt === null ? 'on' : 'stopped',
          ...(stoppedAt === null ? {} : { transcriptStoppedAtTurn: stoppedAt }),
          ...(sound === undefined
            ? { recordingMode: 'transcript_only' as const }
            : {
                recordingMode: 'audio' as const,
                audioRecordingId: sound.id,
                audioLeadMs: Math.max(0, sound.beganAtMs - Date.parse(row.started_at)),
              }),
          meeting: {
            id: row.meeting_id,
            leaveReason: 'lost',
            gap: 'restart',
            ...(row.continues === null ? {} : { continues: row.continues }),
          },
          turns: lines.map(({ idx, role, text, speaker, at_ms }) => ({
            idx,
            role,
            text,
            ...(speaker === null ? {} : { speaker }),
            atMs: at_ms,
          })),
        },
      });
      calls.set(row.meeting_id, await callHolding(store, row.call_id));
    } catch (error) {
      warn(error, 'the words of a meeting that was cut off could not be stored yet; the next start tries again');
    }
  }
  return calls;
}

/** When a meeting is over: by its invitation, or for one joined by hand after as long as Cardea may stay in it. */
export const plannedEnd = (meeting: StoredMeeting, staysMinutes: number): number =>
  meeting.origin === 'operator' ? Date.parse(meeting.startsAt) + staysMinutes * 60_000 : Date.parse(meeting.endsAt);

/** The call a conversation's words are in: its own, or the one it went on with. */
const callHolding = async (db: Store, id: string): Promise<string> =>
  (await db.get<{ call_id: string }>('select call_id from call_parts where session_id = ?', [id]))?.call_id ?? id;

/**
 * Whether a meeting that was cut off is walked into again; decided inside the write that moves it, which counts the
 * try. `rejoins` is false when the operator set `meetings.rejoin_seconds` to 0.
 */
export async function goesOn(
  tx: Store,
  meeting: StoredMeeting,
  target: MeetingTarget | undefined,
  facts: {
    now: number;
    rejoins: boolean;
    /** How many minutes it may stay in this meeting; `listened`: it only listened there at some time. */
    stays(tx: Store, meetingId: string, listened: boolean): Promise<number>;
    calls: ReadonlyMap<string, string>;
  },
): Promise<Resumed | undefined> {
  const run = await tx.get<
    {
      purpose: RunPurpose;
      leaving: string | null;
      silenced: Silenced | null;
      restarts: number;
      listened: number;
      told_sound: number;
      sent_on: number;
    } & QuietRow
  >(
    `select purpose, leaving, silenced, restarts, listened, told_sound, sent_on, quiet, quiet_until, quiet_by
       from meeting_runs where meeting_id = ?`,
    [meeting.id],
  );
  const quiet = quietOf(run, facts.now);
  if (
    run === undefined ||
    target === undefined ||
    !facts.rejoins ||
    facts.now >= plannedEnd(meeting, await facts.stays(tx, meeting.id, Number(run.listened) === 1)) ||
    // Whoever has a reason for it to be gone keeps it: only a dropped connection was nobody's wish.
    (run.leaving !== null && run.leaving !== 'lost') ||
    run.silenced === 'caller' ||
    run.purpose === 'interview' ||
    run.restarts >= MOST_RESTARTS
  ) {
    await tx.run('delete from meeting_runs where meeting_id = ?', [meeting.id]);
    return undefined;
  }
  await tx.run('update meeting_runs set restarts = restarts + 1, leaving = null where meeting_id = ?', [meeting.id]);
  // Cut off again at the door, its words were stored by an earlier start: the last call that ended as lost has them.
  const continues =
    facts.calls.get(meeting.id) ??
    (
      await tx.get<{ id: string }>(
        `select id from calls where meeting_id = ? and leave_reason = 'lost' order by ended_at desc, rowid desc limit 1`,
        [meeting.id],
      )
    )?.id;
  return {
    meeting,
    target,
    purpose: run.purpose,
    ...(continues === undefined ? {} : { continues }),
    ...(run.silenced === null ? {} : { silenced: run.silenced }),
    ...(Number(run.listened) === 1 ? { listened: true as const } : {}),
    ...(Number(run.told_sound) === 1 ? { toldSound: true as const } : {}),
    ...(quiet === undefined ? {} : { quiet }),
    ...(Number(run.sent_on) === 1 ? { sentOn: true as const } : {}),
  };
}
