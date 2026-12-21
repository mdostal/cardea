import { expect } from 'vitest';
import { liveKitPhone, PhoneRooms } from '../../../src/adapters/voice-runtime/livekit/phone.js';
import type { RoomSoundMixer } from '../../../src/room-sound/mixer.js';
import { FakeRelayClient, settle } from '../../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../../support/fake-voice-link.js';
import { createScriptedConversation, fakeClock } from '../../support/scripted-conversation.js';

export function call(mixer?: RoomSoundMixer) {
  const hub = new PhoneRooms('desk');
  const runtime = liveKitPhone(hub, fakeClock().timers);
  const relay = new FakeRelayClient();
  const worker = new FakeVoiceWorker();
  const frames: Int16Array[] = [];
  let agent: (pcm: Int16Array) => void = () => {};
  let publish = () => {};
  const joined = new Promise<void>((resolve) => {
    publish = resolve;
  });
  hub.server = {
    rooms: fakeRoomService(),
    caller: (room) => async (play) => {
      expect(room).toBe('phone-desk-call-1');
      agent = play;
      await joined;
      return async (frame) => {
        await settle(1);
        frames.push(frame);
      };
    },
  };
  const conversation = createScriptedConversation(
    () => ({
      say: 'Putting you through.',
      outcome: { action: { type: 'forward', targetId: 'desk' }, cause: 'decision' },
    }),
    'call-1',
  );
  runtime.bindMedia('call-1', { socket: relay.socket, streamId: 'stream', roomSound: async () => mixer });
  const attaching = runtime.attach({
    sessionId: 'call-1',
    conversation: { ...conversation, openingLine: 'Welcome.' },
    contact: { contactId: 'test', assurance: 'claimed' },
    onEvent: () => {},
  });
  return { hub, worker, runtime, relay, frames, attaching, publish, agent: (pcm: Int16Array) => agent(pcm) };
}
