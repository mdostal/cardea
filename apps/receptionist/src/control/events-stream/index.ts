// The conversation event stream over Server-Sent Events (ui-sse-stream). Operator listener only:
// the public listener never imports this module (test/boundary/public-imports).
export {
  type FrameEvent,
  formatFrame,
  heartbeat,
  parseLastEventId,
  RESET_EVENT,
  resetFrame,
} from './frames.js';
export {
  bearerAuthorizer,
  EVENTS_STREAM_ROUTE,
  type EventsStreamRouteDeps,
  registerEventsStreamRoute,
  STREAM_RECHECK_MS,
  type StreamAuthorize,
  type StreamPrincipal,
} from './plugin.js';
export {
  createEventStream,
  type EventStreamDeps,
  type EventStreams,
  type OpenResult,
  type OpenStream,
  type OpenStreamRequest,
  realStreamClock,
  STREAM_CAP_MESSAGE,
  STREAM_LIMITS,
  type StreamClock,
  type StreamEventStore,
  type StreamLimits,
  type StreamSink,
} from './stream.js';
