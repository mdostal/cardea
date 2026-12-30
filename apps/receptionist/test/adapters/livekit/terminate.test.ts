// S1.107: terminate is the kill path. The worker is told to say the line and
// hang up, the room is deleted once (which cuts the audio for everyone in
// it), a second call does nothing and the first resolves within 500 ms even
// when the room service never answers.
import { type ContactRef, TERMINATE_DEADLINE_MS } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLiveKitRuntime } from '../../../src/adapters/voice-runtime/livekit/runtime.js';
import type { RuntimeEvent } from '../../../src/contracts/index.js';
import { settle } from '../../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../../support/fake-voice-link.js';
import { createScriptedConversation, type FakeModel, fakeClock } from '../../support/scripted-conversation.js';

const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-1', assurance: 'claimed' });

describe('livekit terminate', () => {
  it('terminate deletes the room once, fast', async () => {
    const time = fakeClock();
    const rooms = fakeRoomService({ hang: true });
    const runtime = createLiveKitRuntime({ rooms, timers: time.timers });
    const worker = new FakeVoiceWorker();
    // A model that never answers: terminate must not wait on it.
    const stuck: FakeModel = () => new Promise(() => {});
    const conversation = createScriptedConversation(stuck);
    const events: RuntimeEvent[] = [];
    runtime.bindLink('call-1', worker.link, 'talk-example-1');
    await runtime.attach({ sessionId: 'call-1', contact: CONTACT, conversation, onEvent: (e) => events.push(e) });
    worker.say('Hello?');
    await settle();
    expect(conversation.turns).toHaveLength(1);

    const started = time.clock.now();
    let firstAt: number | undefined;
    const first = runtime.terminate('call-1', 'operator_kill', { speak: 'Sorry, I have to go. Goodbye.' }).then(() => {
      firstAt = time.clock.now();
    });
    const second = runtime.terminate('call-1', 'operator_kill', { speak: 'Sorry, I have to go. Goodbye.' });
    await settle();
    time.elapse(TERMINATE_DEADLINE_MS);
    await Promise.all([first, second]);

    expect(firstAt).toBeDefined();
    expect((firstAt as number) - started).toBeLessThanOrEqual(TERMINATE_DEADLINE_MS);
    expect(rooms.deleted).toEqual(['talk-example-1']);
    expect(worker.received.filter((m) => m.t !== 'turn_done')).toEqual([
      { t: 'say', text: 'Sorry, I have to go. Goodbye.' },
      { t: 'hangup' },
    ]);
    expect(events).toEqual([{ type: 'ended', by: 'engine' }]);

    // A third call after the session is gone does nothing either.
    await runtime.terminate('call-1', 'operator_kill', { speak: 'Again.' });
    expect(rooms.deleted).toHaveLength(1);
    expect(worker.spoken().filter((line) => line === 'Again.')).toEqual([]);
    expect(time.activeTimers()).toBe(0);
  });

  it('an ordinary end deletes the room after the worker has left', async () => {
    const time = fakeClock();
    const rooms = fakeRoomService();
    const runtime = createLiveKitRuntime({ rooms, timers: time.timers });
    const worker = new FakeVoiceWorker();
    const conversation = createScriptedConversation(() => ({
      say: 'Thanks, goodbye.',
      outcome: { action: { type: 'end', reason: 'completed' }, cause: 'decision' },
    }));
    runtime.bindLink('call-2', worker.link, 'talk-example-2');
    await runtime.attach({ sessionId: 'call-2', contact: CONTACT, conversation, onEvent: () => {} });
    worker.say('That is all.');
    await settle();
    expect(worker.received).toEqual([
      { t: 'chunk', id: 1, text: 'Thanks, goodbye.' },
      { t: 'turn_done', id: 1 },
      { t: 'hangup' },
    ]);
    expect(worker.isOpen()).toBe(false);
    expect(rooms.deleted).toEqual(['talk-example-2']);
  });
});

it('a turn that still waited when the call ended is handed on (PANT-4295)', async () => {
  const time = fakeClock();
  const runtime = createLiveKitRuntime({ rooms: fakeRoomService(), timers: time.timers });
  const worker = new FakeVoiceWorker();
  const conversation = createScriptedConversation(() => new Promise(() => {}));
  const last: string[] = [];
  (conversation as { lastWords?: (text: string) => void }).lastWords = (text) => void last.push(text);
  runtime.bindLink('call-3', worker.link, 'talk-example-3');
  await runtime.attach({ sessionId: 'call-3', contact: CONTACT, conversation, onEvent: () => {} });
  worker.say('Hello?');
  worker.say('Tell Robin the gate is open.');
  await settle();
  await runtime.terminate('call-3', 'shutdown');
  expect(last).toEqual(['Tell Robin the gate is open.']);
});
