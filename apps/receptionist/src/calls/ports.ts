// Where post-call results go (s1-call-outcomes, D35). Ports with in-memory
// implementations for the console, tests and the development launcher; the
// SQLite implementations are s1-call-records-ops. Every write happens once,
// at call end, never in the audio path.
import type { CallMemoryNote, CallOutcome, MessageRecord, MessageStorePort, OutcomeSink } from '../contracts/index.js';

export type { CallMemoryNote, MessageStorePort, OutcomeSink };

/**
 * One call as the operator sees it afterwards. `summary` is model-written
 * from untrusted caller text (provenance `summary`); `memory` says whether
 * the contact was remembered and, when not, why.
 */
export interface CallRecord {
  callId: string;
  contactId: string;
  outcome: CallOutcome;
  messageId?: string;
  summary?: string;
  memory?: CallMemoryNote;
  endedAt: string;
}

export interface CallRecordPort {
  save(record: CallRecord): Promise<void>;
  get(callId: string): Promise<CallRecord | undefined>;
  list(opts?: { limit?: number }): Promise<CallRecord[]>;
}

const newestFirst = <T extends { createdAt?: string; endedAt?: string }>(a: T, b: T) =>
  (b.createdAt ?? b.endedAt ?? '').localeCompare(a.createdAt ?? a.endedAt ?? '');

export class InMemoryMessageStore implements MessageStorePort {
  readonly #records = new Map<string, MessageRecord>();

  async save(record: MessageRecord): Promise<void> {
    this.#records.set(record.id, structuredClone(record));
  }

  async get(id: string): Promise<MessageRecord | undefined> {
    const record = this.#records.get(id);
    return record ? structuredClone(record) : undefined;
  }

  async list(opts: { unreadOnly?: boolean; limit?: number } = {}): Promise<MessageRecord[]> {
    const all = [...this.#records.values()].filter((r) => !opts.unreadOnly || r.readAt === undefined).sort(newestFirst);
    return all.slice(0, opts.limit ?? all.length).map((r) => structuredClone(r));
  }

  async markRead(id: string, at: string): Promise<void> {
    const record = this.#records.get(id);
    if (record && record.readAt === undefined) record.readAt = at;
  }
}

export class InMemoryCallRecords implements CallRecordPort {
  readonly #records = new Map<string, CallRecord>();

  async save(record: CallRecord): Promise<void> {
    this.#records.set(record.callId, structuredClone(record));
  }

  async get(callId: string): Promise<CallRecord | undefined> {
    const record = this.#records.get(callId);
    return record ? structuredClone(record) : undefined;
  }

  async list(opts: { limit?: number } = {}): Promise<CallRecord[]> {
    const all = [...this.#records.values()].sort(newestFirst);
    return all.slice(0, opts.limit ?? all.length).map((r) => structuredClone(r));
  }
}

/**
 * The `OutcomeSink` over both ports: one `record` per call saves the message
 * (when one was taken) and the call record. `now` stamps `endedAt`.
 */
export function createOutcomeSink(deps: {
  messages: MessageStorePort;
  calls: CallRecordPort;
  now: () => string;
}): OutcomeSink {
  return {
    async record(entry) {
      if (entry.message) await deps.messages.save(entry.message);
      await deps.calls.save({
        callId: entry.sessionId,
        contactId: entry.contactId,
        outcome: entry.outcome,
        ...(entry.message ? { messageId: entry.message.id } : {}),
        ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
        ...(entry.memory !== undefined ? { memory: entry.memory } : {}),
        endedAt: deps.now(),
      });
    },
  };
}
