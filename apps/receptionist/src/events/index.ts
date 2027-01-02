// The conversation event model (ui-event-model). Operator-side only: the
// public listener never imports this module (test/boundary/public-imports).
export {
  type ConversationEventBus,
  createEventBus,
  type EventBusStats,
  type EventListener,
  emitSafely,
} from './bus.js';
export { type ComposedEvents, type ComposeEventsDeps, composeEvents } from './compose.js';
export {
  type BeginInit,
  type EventingHost,
  type EventingRecordingControl,
  type ForwardReports,
  forwardReports,
  type HostEventMeta,
  outcomeEvents,
  recordingReports,
  runtimeEventSink,
  type SessionEventMeta,
  withEvents,
  withForwardEvents,
  withRecordingEvents,
} from './instrument.js';
export {
  createLiveJournal,
  type JournalGap,
  type JournalRead,
  LIVE_JOURNAL_DEFAULTS,
  type LiveJournal,
  type LiveJournalOptions,
  type LiveSessionSummary,
} from './journal.js';
export {
  CONVERSATION_EVENT_TYPES,
  type ConversationEvent,
  ConversationEventSchema,
  type ConversationEventType,
  dataSchemaFindings,
  EVENT_ID_PATTERN,
  EVENT_SCHEMAS,
  EVENT_UNTRUSTED_SOURCES,
  type EventData,
  type EventUntrusted,
  eventId,
  type NewConversationEvent,
  SESSION_CONTROLS,
  type SessionRef,
  UNTRUSTED_SOURCES,
  UNTRUSTED_TEXT_MAX,
  type UntrustedSource,
  type UntrustedText,
  USAGE_CAPABILITIES,
  USAGE_UNITS,
  type UsageCapability,
  type UsageUnit,
  untrustedText,
} from './types.js';
export { type ConversationUsage, type SpeechAdapters, type UsageInput, type UsageItem, usageItems } from './usage.js';
