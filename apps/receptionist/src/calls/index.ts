// Post-call code (s1-call-outcomes, D35): outcomes, messages, the summary,
// contact memory and the ports they are written to.

export { type FinishDeps, type FinishingConversation, finishCall, mapCallOutcome } from './finish.js';
export { type CallHostDeps, createCallHost } from './host.js';
export {
  createInMemoryMemory,
  type InMemoryMemory,
  type MemoryCapability,
  MemoryRefusedError,
  mayHoldPrivate,
} from './memory-seam.js';
export { callMemoryKey, LAST_CALL_KEY, type RememberedCall, rememberCall } from './memory-writer.js';
export { buildMessageRecord, cleanMessageFields, MESSAGE_CAPS, type MessageFields } from './message.js';
export {
  type CallRecord,
  type CallRecordPort,
  createOutcomeSink,
  InMemoryCallRecords,
  InMemoryMessageStore,
} from './ports.js';
export {
  type CallFacts,
  type CallWrite,
  callRecordsFromStores,
  createCallRecordsAccess,
  createSqliteOutcomeSink,
  keptTurns,
  recordCall,
  SqliteCallStore,
  SqliteMessageStore,
  UNKNOWN_CALL_FACTS,
} from './sqlite-store.js';
export { SUMMARY_MAX_CHARS, type SummaryDeps, type SummaryInput, summarise, templateSummary } from './summary.js';
