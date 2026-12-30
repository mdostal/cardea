// One meeting, one call (PANT-4247): a conversation that goes on with an earlier one, after its connection dropped or
// the service was killed, is written into that one's call. Its turns and events follow the ones that are there, each
// with its time from the start of the first; the notes are written again from the whole of it.
import { writeCompanion } from '../meetings/companion/record.js';
import { findingUses } from '../meetings/findings.js';
import type { Store } from '../store/sqlite.js';
import { closeGaps, openGap, stillUnheard, writeUnheard } from './gaps.js';
import type { StoredTurn } from './records.js';
import type { CallWrite } from './sqlite-store.js';

/** Where a later conversation lands in the call it goes on with. */
export interface Continued {
  callId: string;
  /** What its event numbers move up by. */
  eventsAfter: number;
}

interface Earlier {
  started_at: string;
  ended_at: string;
  outcome_kind: string;
  recording_state: 'on' | 'off' | 'stopped';
  transcript_stopped_at_turn: number | null;
  counters_json: string;
  summary: string | null;
  recording_mode: string | null;
  audio_recording_id: string | null;
  more_audio_recording_ids: string | null;
  audio_end_ms: number | null;
}

/** The earlier call of the same meeting, when it is still there: one that was erased is not brought back. */
async function earlierCall(tx: Store, call: CallWrite): Promise<Earlier | undefined> {
  const { meeting } = call.facts;
  if (meeting?.continues === undefined) return undefined;
  return tx.get<Earlier>(
    `select started_at, ended_at, outcome_kind, recording_state, transcript_stopped_at_turn, counters_json, summary,
       recording_mode, audio_recording_id, more_audio_recording_ids, audio_end_ms from calls where id = ? and meeting_id = ?`,
    [meeting.continues, meeting.id],
  );
}

const added = (before: string, after: Readonly<Record<string, number>>): Record<string, number> => {
  const sum: Record<string, number> = { ...(JSON.parse(before) as Record<string, number>) };
  for (const [name, value] of Object.entries(after)) sum[name] = (sum[name] ?? 0) + value;
  return sum;
};

/** Adds a conversation to the call it goes on with; undefined when there is none, and it is a call of its own. */
export async function continueCall(
  tx: Store,
  call: CallWrite,
  turns: readonly StoredTurn[],
  audioIds: readonly string[],
): Promise<Continued | undefined> {
  const { facts } = call;
  const { meeting } = facts;
  const earlier = await earlierCall(tx, call);
  if (earlier === undefined || meeting?.continues === undefined) return undefined;
  const callId = meeting.continues;

  const last = await tx.get<{ idx: number | null; at: number | null }>(
    'select max(idx) as idx, max(at_ms) as at from call_turns where call_id = ?',
    [callId],
  );
  const from = (last?.idx ?? -1) + 1;
  // Never before the last line that is there, also when the clock stepped back in between.
  const shift = Math.max(
    last?.at ?? 0,
    Math.round(Date.parse(facts.startedAt || call.endedAt) - Date.parse(earlier.started_at)),
  );
  for (const turn of turns) {
    await tx.run('insert into call_turns (call_id, idx, role, text, speaker, at_ms) values (?, ?, ?, ?, ?, ?)', [
      callId,
      from + turn.idx,
      turn.role,
      turn.text,
      turn.speaker ?? null,
      turn.atMs === undefined ? null : shift + Math.max(0, Math.round(turn.atMs)),
    ]);
  }
  await closeGaps(tx, callId, shift);
  await tx.run('insert into call_parts (session_id, call_id, starts_ms) values (?, ?, ?)', [
    call.callId,
    callId,
    shift,
  ]);
  const unheard = meeting.unheard ?? [];
  await writeUnheard(tx, callId, Date.parse(earlier.started_at), unheard);
  if (meeting.leaveReason === 'lost' && !stillUnheard(unheard)) {
    await openGap(tx, callId, Date.parse(call.endedAt) - Date.parse(earlier.started_at), meeting.gap ?? 'connection');
  }

  // Stopped before this part began, it keeps the turn it was stopped at.
  const state = facts.recordingState === 'off' ? earlier.recording_state : facts.recordingState;
  const stoppedAt =
    state !== 'stopped'
      ? null
      : earlier.recording_state === 'stopped' && turns.length === 0
        ? earlier.transcript_stopped_at_turn
        : from + turns.length;
  // What came of the meeting: the later part's word, unless only the earlier one had something to say.
  const keepsOutcome = call.outcome.kind === 'ended' && earlier.outcome_kind !== 'ended';
  const summary = [...new Set([earlier.summary, call.summary].filter((text) => text))].join('\n');
  await tx.run(
    `update calls set ended_at = max(ended_at, ?), leave_reason = ?, counters_json = ?, recording_state = ?,
       transcript_stopped_at_turn = ?, summary = ?, memory_note = coalesce(?, memory_note) where id = ?`,
    [
      call.endedAt,
      meeting.leaveReason,
      JSON.stringify(added(earlier.counters_json, facts.counters)),
      state,
      stoppedAt,
      summary === '' ? null : summary,
      call.memory ?? null,
      callId,
    ],
  );
  if (!keepsOutcome) {
    await tx.run('update calls set outcome_kind = ?, outcome_json = ? where id = ?', [
      call.outcome.kind,
      JSON.stringify(call.outcome),
      callId,
    ]);
  }
  if (audioIds.length > 0) {
    const more = JSON.parse(earlier.more_audio_recording_ids ?? '[]') as string[];
    const first = earlier.audio_recording_id ?? audioIds[0];
    const rest = earlier.audio_recording_id === null ? audioIds.slice(1) : audioIds;
    // One meeting has one recording, which both parts name (PANT-4250).
    const all = [...new Set([...more, ...rest])].filter((id) => id !== first);
    await tx.run(
      `update calls set recording_mode = 'audio', audio_recording_id = ?, more_audio_recording_ids = ? where id = ?`,
      [first, all.length === 0 ? null : JSON.stringify(all), callId],
    );
    if (earlier.audio_recording_id === null && facts.audioLeadMs !== undefined) {
      await tx.run('update calls set audio_lead_ms = ? where id = ?', [
        shift + Math.max(0, Math.round(facts.audioLeadMs)),
        callId,
      ]);
    }
    await tx.run('update calls set audio_end_ms = ? where id = ?', [
      facts.audioEndMs === undefined ? null : shift + Math.max(0, Math.round(facts.audioEndMs)),
      callId,
    ]);
  } else if (earlier.audio_recording_id !== null && state !== 'stopped' && turns.length > 0) {
    // The words went on and the sound did not: it ends where the earlier part did.
    await tx.run('update calls set audio_end_ms = coalesce(audio_end_ms, ?) where id = ?', [
      Math.max(0, Date.parse(earlier.ended_at) - Date.parse(earlier.started_at)),
      callId,
    ]);
  }

  const seqs = await tx.get<{ low: number | null; high: number | null }>(
    'select min(seq) as low, max(seq) as high from call_events where call_id = ?',
    [callId],
  );
  if (facts.recordingState !== 'off') {
    // The private stream counts down from -1.
    const below = Math.max(0, -(seqs?.low ?? 0));
    await writeCompanion(
      tx,
      callId,
      (meeting.companion ?? []).map((event) => ({ ...event, seq: event.seq + below })),
    );
  }
  const moved = turns.map((turn) => ({ ...turn, idx: from + turn.idx }));
  for (const use of findingUses(meeting.research ?? [], moved)) {
    const known = await tx.run(
      'update call_research set said_at = coalesce(said_at, ?) where call_id = ? and claim = ? and source = ?',
      [use.saidAt ?? null, callId, use.claim, use.source],
    );
    if (known.changes > 0) continue;
    await tx.run(
      `insert into call_research (call_id, idx, claim, source, said_at)
         select ?, coalesce(max(idx), -1) + 1, ?, ?, ? from call_research where call_id = ?`,
      [callId, use.claim, use.source, use.saidAt ?? null, callId],
    );
  }
  await notesAgain(tx, callId, turns);
  // Never import a second recorder's full transcript after a stop.
  if (state === 'stopped') await tx.run('delete from call_comparisons where call_id = ?', [callId]);
  else await tx.run("update call_comparisons set state = 'waiting', result = null where call_id = ?", [callId]);
  return { callId, eventsAfter: Math.max(0, seqs?.high ?? 0) };
}

/** The notes are of the whole meeting: what was written of its first part is written again. */
async function notesAgain(tx: Store, callId: string, turns: readonly StoredTurn[]): Promise<void> {
  if (!turns.some((turn) => turn.role === 'party')) return;
  await tx.run('delete from call_action_items where call_id = ?', [callId]);
  await tx.run(
    `insert into call_notes (call_id) values (?)
       on conflict (call_id) do update set state = 'waiting', result = null, failures = 0`,
    [callId],
  );
}
