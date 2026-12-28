// Where guard and monitor verdicts are recorded (s1-safety-minimum). A record
// holds a reason code, counters and the session id: numbers and closed codes
// only, never what was said. The SQLite audit row arrives with
// s1-call-records-ops; until then the application supplies the sink.
import type { GuardReasonCode, GuardVerdict } from '../safety-types.js';

/** Which check produced a verdict. A closed list, so a record cannot carry free text. */
export type SafetyCheck =
  | 'caller_repeat'
  | 'reply_repeat'
  | 'silence'
  | 'duration'
  | 'turns'
  | 'dtmf_rate'
  | 'tool_call'
  | 'counter'
  | 'forbidden_text'
  | 'protected_run'
  | 'confidential_run'
  | 'output_length'
  | 'unreadable_output'
  | 'human_claim'
  | 'agreement'
  | 'price';

/** One verdict as it is audited. Every member is an id, a closed code or a number. */
export interface VerdictRecord {
  sessionId: string;
  source: 'monitor' | 'guard';
  verdict: Exclude<GuardVerdict['verdict'], 'allow'>;
  reason: GuardReasonCode;
  check: SafetyCheck;
  counters: Readonly<Record<string, number>>;
  /** The injected clock's time, when the source has a clock. */
  atMs?: number;
}

/** Receives every verdict other than `allow`, as it is given. */
export interface VerdictSink {
  record(entry: VerdictRecord): void;
}
