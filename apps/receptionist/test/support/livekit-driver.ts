// The voice runtime conformance driver for the LiveKit runtime
// (s1-livekit-runtime): plays the caller through a `FakeVoiceWorker` over
// the bridge and moves a fake clock. Test-only.
import type { ContactRef } from '@cardea/conversation';
import { liveKitPhone, PhoneRooms } from '../../src/adapters/voice-runtime/livekit/phone.js';
import { createLiveKitRuntime, type LiveKitRuntimeDeps } from '../../src/adapters/voice-runtime/livekit/runtime.js';
import type { LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import type { DriverCall, VoiceRuntimeDriver } from '../conformance/voice-runtime.suite.js';
import { FakeRelayClient, settle } from './fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from './fake-voice-link.js';
import { fakeClock } from './scripted-conversation.js';

let nextCall = 1;

export function liveKitDriver(deps: Partial<LiveKitRuntimeDeps> = {}, phone = false): VoiceRuntimeDriver {
  const time = fakeClock();
  const hub = new PhoneRooms('example');
  const runtime = phone
    ? liveKitPhone(hub, time.timers)
    : createLiveKitRuntime({ rooms: fakeRoomService(), timers: time.timers, ...deps });
  return {
    runtime,
    async call(conversation: LiveConversation, contact: ContactRef): Promise<DriverCall> {
      const worker = new FakeVoiceWorker();
      const n = nextCall++;
      const sessionId = `call-${n}`;
      const events: RuntimeEvent[] = [];
      const relay = new FakeRelayClient();
      if ('bindMedia' in runtime) {
        hub.server = {
          rooms: fakeRoomService(),
          caller: (room) => async () => {
            hub.accept(room, worker.link);
            return async () => {};
          },
        };
        runtime.bindMedia(sessionId, { socket: relay.socket, streamId: sessionId });
      } else runtime.bindLink(sessionId, worker.link, `talk-example-${n}`);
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
          if (phone) relay.socket.close(1000);
          else worker.hangUp();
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
