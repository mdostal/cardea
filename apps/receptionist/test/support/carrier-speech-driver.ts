// The voice runtime conformance driver for the carrier-speech runtime
// (s1-carrier-speech-runtime): plays the caller through a `FakeRelayClient`
// and moves a fake clock. Test-only.
import type { ContactRef } from '@cardea/conversation';
import {
  type CarrierSpeechDeps,
  createCarrierSpeechRuntime,
} from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import type { LiveConversation, RuntimeEvent } from '../../src/contracts/index.js';
import type { DriverCall, VoiceRuntimeDriver } from '../conformance/voice-runtime.suite.js';
import { FakeRelayClient, settle } from './fake-relay.js';
import { fakeClock } from './scripted-conversation.js';

let nextCall = 1;

export function carrierSpeechDriver(deps: Partial<CarrierSpeechDeps> = {}): VoiceRuntimeDriver {
  const time = fakeClock();
  const runtime = createCarrierSpeechRuntime({ clock: time.clock, timers: time.timers, ...deps });
  return {
    runtime,
    async call(conversation: LiveConversation, contact: ContactRef): Promise<DriverCall> {
      const relay = new FakeRelayClient();
      const sessionId = `call-${nextCall++}`;
      const events: RuntimeEvent[] = [];
      runtime.bindSocket(sessionId, relay.socket);
      await runtime.attach({ sessionId, contact, conversation, onEvent: (event) => events.push(event) });
      relay.setup();
      await settle();
      return {
        sessionId,
        events,
        async sayAsCaller(text) {
          relay.say(text);
          await settle();
        },
        async hangUp() {
          relay.hangUp();
          await settle();
        },
        readSpoken: () => relay.spoken(),
      };
    },
    async elapse(ms) {
      time.elapse(ms);
      await settle();
    },
    dispose: () => runtime.dispose(),
  };
}
