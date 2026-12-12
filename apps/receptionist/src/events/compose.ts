// The one place the event decorators are applied (ui-event-model). The
// composition root calls it where the real host is built (one line, once
// s1-console-channel is on dev); until then the tests call it on the stub
// host. The outcome sink is decorated first because the host passes each
// call's outcome to it inside `finish`, so `message.taken` lands before
// `session.ended`.
import type { RecordingControl } from '@cardea/conversation';
import type { ConversationHost, LiveChannelAdapter, OutcomeSink, RuntimeEvent } from '../contracts/index.js';
import type { ConversationEventBus } from './bus.js';
import {
  type EventingHost,
  type EventingRecordingControl,
  type HostEventMeta,
  outcomeEvents,
  runtimeEventSink,
  withEvents,
  withForwardEvents,
  withRecordingEvents,
} from './instrument.js';
import type { SessionRef } from './types.js';

export interface ComposeEventsDeps<C extends LiveChannelAdapter, S extends OutcomeSink> {
  bus: ConversationEventBus;
  meta: HostEventMeta;
  /** The host, or a factory that builds it around the decorated outcome sink. */
  host: ConversationHost | ((wired: { outcomeSink?: S }) => ConversationHost);
  outcomeSink?: S;
  channel?: C;
  recording?: RecordingControl;
}

export interface ComposedEvents<C extends LiveChannelAdapter, S extends OutcomeSink> {
  host: EventingHost;
  outcomeSink?: S;
  channel?: C;
  recording?: EventingRecordingControl;
  /** The `onEvent` to attach a voice runtime with. */
  runtimeSink(ref: SessionRef | string, next?: (e: RuntimeEvent) => void): (e: RuntimeEvent) => void;
}

export function composeEvents<C extends LiveChannelAdapter, S extends OutcomeSink>(
  deps: ComposeEventsDeps<C, S>,
): ComposedEvents<C, S> {
  const { bus } = deps;
  const outcomeSink = deps.outcomeSink ? outcomeEvents(deps.outcomeSink, bus) : undefined;
  const inner = typeof deps.host === 'function' ? deps.host({ outcomeSink }) : deps.host;
  return {
    host: withEvents(inner, bus, deps.meta),
    outcomeSink,
    channel: deps.channel ? withForwardEvents(deps.channel, bus) : undefined,
    recording: deps.recording ? withRecordingEvents(deps.recording, bus) : undefined,
    runtimeSink: (ref, next) => runtimeEventSink(bus, ref, next),
  };
}
