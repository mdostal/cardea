// The stored calls and messages of one receptionist as its readers see them (s1-call-records-ops).
// Declared here, beside the store that writes them, so the call path never imports the operations
// layer (B5.27); `operations/types.ts` re-exports them for the operation handlers.
import type { CallOutcome } from '../contracts/outcome.js';
import type { CallEvent } from '../events/sqlite-event-store.js';
import type { AuditActor } from '../log/audit.js';

/** A stored message as the operations read it (s1-call-records-ops). Caller fields are untrusted text. */
export interface StoredMessage {
  id: string;
  callId: string | null;
  contactId: string;
  callerName: string | null;
  callbackNumber: string | null;
  reason: string | null;
  note: string | null;
  summary: string;
  createdAt: string;
  readAt: string | null;
}

/** One stored call. `outcome` is the typed `CallOutcome`; `summary` and turn text are untrusted. */
export interface StoredCall {
  id: string;
  contactId: string;
  startedAt: string;
  endedAt: string;
  channelId: string;
  runtimeId: string;
  modelId: string;
  rulesHash: string;
  outcome: CallOutcome;
  counters: Record<string, number>;
  recordingState: 'on' | 'off' | 'stopped';
  transcriptStoppedAtTurn: number | null;
  /** `audio` when the carrier recorded the call, `transcript_only` otherwise; null for a call written before this was kept. */
  recordingMode: 'audio' | 'transcript_only' | null;
  /** The carrier's id of the audio recording; null when no audio was recorded. */
  audioRecordingId: string | null;
  /** The ids of further recordings of the call, when the operator stopped and started it again. */
  moreAudioRecordingIds: readonly string[];
  summary: string | null;
  memory: string | null;
  messageId: string | null;
}

export interface StoredTurn {
  idx: number;
  role: 'party' | 'assistant' | 'operator';
  text: string;
}

/** One receptionist's calls and messages, read from its own database file only (D10). */
export interface CallRecordsAccess {
  listMessages(opts: { unreadOnly: boolean; limit: number }): Promise<StoredMessage[]>;
  getMessage(id: string): Promise<StoredMessage | undefined>;
  /** Sets `read_at` once and writes the `message_read` audit row in the same transaction; undefined when no such message. */
  markMessageRead(
    id: string,
    at: string,
    audit: { actor: AuditActor },
  ): Promise<{ readAt: string; changed: boolean } | undefined>;
  listCalls(opts: { limit: number }): Promise<StoredCall[]>;
  getCall(id: string): Promise<{ call: StoredCall; turns: StoredTurn[] } | undefined>;
  /** The kept conversation events of a call with `seq > afterSeq`, oldest first; undefined when no such call. */
  listEvents(callId: string, afterSeq: number, limit: number): Promise<CallEvent[] | undefined>;
}
