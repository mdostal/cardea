// One stored call as it is read from a receptionist's own file, for every list and card that shows one. The texts and
// the caller's number are outside data and stay marked by whoever returns them.
import type { CallOutcome, LeaveReason, NumberCheck } from '../contracts/index.js';
import type { CallLabel } from './conversations.js';
import type { MissedKind } from './missed.js';
import type { StoredCall } from './records.js';

export interface CallRow {
  id: string;
  contact_id: string;
  started_at: string;
  ended_at: string;
  channel_id: string;
  runtime_id: string;
  model_id: string;
  rules_hash: string;
  outcome_json: string;
  counters_json: string;
  recording_state: 'on' | 'off' | 'stopped';
  transcript_stopped_at_turn: number | null;
  summary: string | null;
  memory_note: string | null;
  recording_mode: 'audio' | 'transcript_only' | null;
  audio_recording_id: string | null;
  more_audio_recording_ids: string | null;
  audio_lead_ms: number | null;
  audio_end_ms: number | null;
  meeting_id: string | null;
  leave_reason: LeaveReason | null;
  caller_assurance: 'claimed' | 'carrier_attested' | 'verified';
  number_check: NumberCheck | null;
  listed_name: string | null;
  caller_number: string | null;
  number_withheld: 0 | 1 | null;
  line_id: string | null;
  assistant: string | null;
  missed: MissedKind | null;
  message_id: string | null;
  message_summary: string | null;
  caller_name: string | null;
  label: CallLabel | null;
  archived_at: string | null;
}

/** The name the caller of call `c` gave, in a message or a booking. */
export const CALLER_NAME = `coalesce(
    (select m.caller_name from messages m where m.call_id = c.id and m.caller_name is not null limit 1),
    (select b.attendee_name from booking_requests b
      where b.contact_id = c.contact_id and b.origin = 'caller' and b.created_at between c.started_at and c.ended_at
      order by b.created_at desc limit 1))`;

export const CALL_SELECT = `select c.id, c.contact_id, c.started_at, c.ended_at, c.channel_id, c.runtime_id, c.model_id,
  c.rules_hash, c.outcome_json, c.counters_json, c.recording_state, c.transcript_stopped_at_turn, c.summary,
  c.memory_note, c.recording_mode, c.audio_recording_id, c.more_audio_recording_ids, c.audio_lead_ms, c.audio_end_ms,
  c.meeting_id, c.leave_reason, c.caller_assurance, c.number_check, c.listed_name, c.missed,
  c.caller_number, c.number_withheld, c.line_id, c.assistant,
  (select m.id from messages m where m.call_id = c.id limit 1) as message_id,
  (select m.summary from messages m where m.call_id = c.id limit 1) as message_summary,
  ${CALLER_NAME} as caller_name,
  (select l.label from call_labels l where l.call_id = c.id) as label,
  (select l.archived_at from call_labels l where l.call_id = c.id) as archived_at from calls c`;

export const toStoredCall = (row: CallRow): StoredCall => ({
  id: row.id,
  contactId: row.contact_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  channelId: row.channel_id,
  runtimeId: row.runtime_id,
  modelId: row.model_id,
  rulesHash: row.rules_hash,
  outcome: JSON.parse(row.outcome_json) as CallOutcome,
  counters: JSON.parse(row.counters_json) as Record<string, number>,
  recordingState: row.recording_state,
  transcriptStoppedAtTurn: row.transcript_stopped_at_turn,
  recordingMode: row.recording_mode,
  audioRecordingId: row.audio_recording_id,
  moreAudioRecordingIds:
    row.more_audio_recording_ids === null ? [] : (JSON.parse(row.more_audio_recording_ids) as string[]),
  audioLeadMs: row.audio_lead_ms ?? null,
  audioEndMs: row.audio_end_ms ?? null,
  summary: row.summary,
  memory: row.memory_note,
  messageId: row.message_id,
  meetingId: row.meeting_id,
  leaveReason: row.leave_reason,
  callerAssurance: row.caller_assurance,
  numberCheck: row.number_check ?? null,
  listedName: row.listed_name ?? null,
  callerNumber: row.caller_number ?? null,
  numberWithheld: row.number_withheld === null ? null : row.number_withheld === 1,
  lineId: row.line_id ?? null,
  assistant: row.assistant ?? null,
  missed: row.missed ?? null,
  callerName: row.caller_name,
  messageSummary: row.message_summary,
  label: row.label ?? null,
  archivedAt: row.archived_at ?? null,
});
