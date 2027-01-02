// Call and message records as `calls.*` and `messages.*` return them through the API: ids, times and
// outcomes in `data`, every caller-derived field only in `untrusted`, keyed by its JSON path.
// Placeholder names, the fictional 555-01xx range and example.com only.
import type { CallResult } from '../../src/api/client';
import type { CallOutcome, CallRecord, CallSummary, MessageRecord, Untrusted } from '../../src/api/operations';

const minute = 60_000;
/** A fixed morning; tests that need "today" pass this as the clock. */
export const NOW = new Date('2026-12-12T12:00:00.000Z');

export function callRow(n: number, outcome: CallOutcome, minutesAgo: number, seconds = 125): CallSummary {
  const start = NOW.getTime() - minutesAgo * minute;
  return {
    id: `c-${String(n).padStart(4, '0')}`,
    started_at: new Date(start).toISOString(),
    ended_at: new Date(start + seconds * 1000).toISOString(),
    channel_id: 'phone',
    runtime_id: 'carrier-speech',
    model_id: 'm-1',
    outcome,
    message_id: outcome.kind === 'message_taken' ? outcome.messageId : null,
    recording_state: 'on',
    recording_mode: 'transcript_only',
    has_audio: false,
    path: 'phone',
    meeting_id: null,
    leave_reason: null,
    vouched_by: null,
    number_check: null,
    number_withheld: null,
    line_id: null,
    missed: null,
    label: null,
    archived_at: null,
  };
}

export const FORWARDED: CallOutcome = { kind: 'forwarded', targetId: 'front-desk', mode: 'cold', reached: 'yes' };
export const taken = (messageId: string): CallOutcome => ({ kind: 'message_taken', messageId, why: 'no_fit' });
export const ENDED: CallOutcome = { kind: 'ended', why: 'limit_reached' };

export function callRecord(row: CallSummary, turns: number): CallRecord {
  return {
    ...row,
    rules_hash: '3f9a1c7e5b2d4a60',
    counters: { turns, tool_calls: 1 },
    transcript_stopped_at_turn: null,
    audio_recording_id: null,
    more_audio_recording_ids: [],
    audio_lead_ms: null,
    audio_end_ms: null,
    gaps: [],
    memory: null,
    sensitive_withheld: false,
    summary: null,
    transcript: Array.from({ length: turns }, (_, idx) => ({
      idx,
      role: idx % 2 === 0 ? ('assistant' as const) : ('party' as const),
      at_ms: null,
    })),
  };
}

export interface MessageText {
  caller_name: string;
  callback_number: string;
  reason: string;
  note: string;
  summary: string;
}

export function messageText(n: number): MessageText {
  return {
    caller_name: `Sam Example ${n}`,
    callback_number: `555-01${String(10 + n).slice(-2)}`,
    reason: `Delivery number ${n}`,
    note: `Leave it at the side door, ${n}.`,
    summary: `Caller ${n} asked about a delivery.`,
  };
}

export function messageRow(n: number, read: boolean, minutesAgo: number): MessageRecord {
  const at = new Date(NOW.getTime() - minutesAgo * minute).toISOString();
  return { id: `m-${n}`, call_id: `c-${n}`, created_at: at, read, read_at: read ? at : null };
}

/** The envelope's `untrusted` part for a message list: each text field under its JSON path. */
export function messagesUntrusted(texts: readonly MessageText[]): Untrusted {
  const untrusted: Untrusted = {};
  texts.forEach((text, i) => {
    for (const [field, value] of Object.entries(text)) {
      untrusted[`messages[${i}].${field}`] = {
        text: value,
        source: field === 'summary' ? 'summary' : 'party',
        truncated: false,
      };
    }
  });
  return untrusted;
}

export const done = <O>(data: O, untrusted: Untrusted = {}): CallResult<O> => ({ kind: 'done', data, untrusted });
