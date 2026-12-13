// The voice runtime conformance driver for the LiveKit runtime
// (s1-livekit-runtime): plays the caller through a `FakeVoiceWorker` over
// the bridge and moves a fake clock. Test-only.
import type { ContactRef } from '@cardea/conversation';
import { createLiveKitRuntime, type LiveKitRuntimeDeps } from '../../src/adapters/voice-runtime/livekit/runtime.js';
import type { LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import type { DriverCall, VoiceRuntimeDriver } from '../conformance/voice-runtime.suite.js';
import { settle } from './fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from './fake-voice-link.js';
import { fakeClock } from './scripted-conversation.js';

let nextCall = 1;

export function liveKitDriver(deps: Partial<LiveKitRuntimeDeps> = {}): VoiceRuntimeDriver {
  const time = fakeClock();
  const runtime = createLiveKitRuntime({ rooms: fakeRoomService(), timers: time.timers, ...deps });
  return {
    runtime,
    async call(conversation: LiveConversation, contact: ContactRef): Promise<DriverCall> {
      const worker = new FakeVoiceWorker();
      const n = nextCall++;
      const sessionId = `call-${n}`;
      const events: RuntimeEvent[] = [];
      runtime.bindLink(sessionId, worker.link, `talk-example-${n}`);
      await runtime.attach({ sessionId, contact, conversation, onEvent: (event) => events.push(event) });
      await settle();
      return {
        sessionId,
        events,
        async sayAsCaller(text) {
          worker.say(text);
          await settle();
        },
        async hangUp() {
          worker.hangUp();
          await settle();
        },
        readSpoken: () => worker.spoken(),
      };
    },
    async elapse(ms) {
      time.elapse(ms);
      await settle();
    },
    dispose: () => runtime.dispose(),
  };
}
