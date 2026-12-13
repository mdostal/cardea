// The operations the UI calls, by name, with their input and output types. One line per
// operation: a screen story adds its own line here and nothing else in this file. The names and
// shapes come from the operations registry (D27); the UI has no route of its own.

export interface UntrustedText {
  text: string;
  source: 'party' | 'assistant' | 'operator' | 'summary' | 'translation';
  truncated: boolean;
}

/** Outside text, keyed by the JSON path of the output field it belongs to (the F6b envelope). */
export type Untrusted = Record<string, UntrustedText>;

export interface ReceptionistSummary {
  slug: string;
  level: string;
}

/** How a call ended, as the call records store it. A forward names a configured target id, never a number. */
export type CallOutcome =
  | { kind: 'forwarded'; targetId: string; mode: 'cold' | 'warm' | 'simulated'; reached: 'yes' | 'no' | 'unknown' }
  | { kind: 'message_taken'; messageId: string; why: string }
  | { kind: 'ended'; why: string };

/**
 * One finished call as `calls.list` returns it (`s1-call-records-ops`). Ids, times and the outcome
 * only; caller-derived text stays in the envelope's `untrusted` field.
 */
export interface CallSummary {
  id: string;
  started_at: string;
  ended_at: string;
  channel_id: string;
  runtime_id: string;
  model_id: string;
  outcome: CallOutcome;
  message_id: string | null;
  recording_state: 'on' | 'off' | 'stopped';
}

/**
 * One call as `calls.show` returns it. `summary` and each turn's `text` are marked fields: the API
 * moves them to `untrusted` (`call.summary`, `call.transcript[<i>].text`); `sensitive_withheld` is
 * true when the token lacks `read_sensitive`, and then both are null.
 */
export interface CallRecord extends CallSummary {
  rules_hash: string;
  counters: Record<string, number>;
  transcript_stopped_at_turn: number | null;
  memory: string | null;
  sensitive_withheld: boolean;
  summary?: string | null;
  transcript: { idx: number; role: 'party' | 'assistant' | 'operator'; text?: string }[] | null;
}

/**
 * One message as `messages.list` and `messages.show` return it. The caller fields and the summary
 * are marked; the API returns them only in `untrusted` (`messages[<i>].caller_name`, ...).
 */
export interface MessageRecord {
  id: string;
  call_id: string | null;
  created_at: string;
  read: boolean;
  read_at: string | null;
  caller_name?: string | null;
  callback_number?: string | null;
  reason?: string | null;
  note?: string | null;
  summary?: string;
}

/** A stored conversation event as `calls.events` returns it (`ui-event-store-ops`); text only in `untrusted`. */
export interface CallEvent {
  seq: number;
  type: string;
  sessionId: string;
  at: string;
  data: Record<string, unknown>;
}

/** One signed-in browser as `ui.sessions.list` returns it. */
export interface UiSessionSummary {
  id: string;
  device: string;
  receptionists: string[];
  scopes: string[];
  created_at: string;
  expires_at: string;
}

/**
 * How a test conversation on the talk page ended, as `talk.say` and `talk.end` return it. A forward
 * is simulated: `target_label` is the configured target's label, never a number.
 */
export type TalkOutcome =
  | {
      kind: 'forwarded';
      target_id: string;
      target_label: string | null;
      mode: 'cold' | 'warm' | 'simulated';
      reached: 'yes' | 'no' | 'unknown';
    }
  | { kind: 'message_taken'; message_id: string; why: string }
  | { kind: 'ended'; why: string };

export interface Operations {
  'receptionist.list': { input: Record<string, never>; output: { receptionists: ReceptionistSummary[] } };
  'calls.list': { input: { slug: string; limit?: number }; output: { calls: CallSummary[] } };
  'calls.show': { input: { slug: string; id: string }; output: { call: CallRecord } };
  'calls.events': { input: { slug: string; call_id: string; limit?: number }; output: { events: CallEvent[] } };
  'messages.list': { input: { slug: string; unread?: boolean; limit?: number }; output: { messages: MessageRecord[] } };
  'messages.show': { input: { slug: string; id: string }; output: { message: MessageRecord } };
  'messages.mark_read': {
    input: { slug: string; id: string };
    output: { id: string; read_at: string; changed: boolean };
  };
  'ui.sessions.list': { input: Record<string, never>; output: { sessions: UiSessionSummary[] } };
  'ui.sessions.revoke': { input: { id: string; confirm?: string }; output: { revoked: true; id: string } };
  'talk.start': { input: { slug: string; caller_label?: string }; output: { session_id: string } };
  'talk.say': {
    input: { session_id: string; text: string };
    output: { session_id: string; outcome: TalkOutcome | null };
  };
  'talk.end': { input: { session_id: string }; output: { session_id: string; outcome: TalkOutcome } };
  'talk.voice': { input: { slug: string }; output: { configured: boolean } };
}

/**
 * The outside text the envelope holds for the output field at `path` (`messages[0].caller_name`).
 * The F6b envelope keys are JSON paths; a leading `$.` is accepted too.
 */
export function untrustedAt(untrusted: Untrusted, path: string): UntrustedText | undefined {
  const value = untrusted[path] ?? untrusted[`$.${path}`];
  return value && typeof value.text === 'string' ? value : undefined;
}

export type OperationName = keyof Operations;
export type OperationInput<N extends OperationName> = Operations[N]['input'];
export type OperationOutput<N extends OperationName> = Operations[N]['output'];
