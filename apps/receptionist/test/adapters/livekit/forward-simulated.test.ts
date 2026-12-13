// S1.109: there is no phone leg on the local runtime, so a forward is
// simulated. The agent says it would connect the caller to the target's
// label (never a number), the conversation finishes as a simulated forward,
// and nothing is dialled or moved to another room.
import type { ContactRef } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { simulatedForwardLine } from '../../../src/adapters/voice-runtime/livekit/bridge.js';
import { createLiveKitRuntime } from '../../../src/adapters/voice-runtime/livekit/runtime.js';
import type { RuntimeEvent } from '../../../src/contracts/index.js';
import { FICTIONAL_NUMBER } from '../../screening/fixtures.js';
import { settle } from '../../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../../support/fake-voice-link.js';
import { createScriptedConversation, fakeClock } from '../../support/scripted-conversation.js';

const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-1', assurance: 'claimed' });

describe('livekit local forward', () => {
  it('local forward is simulated', async () => {
    const time = fakeClock();
    const rooms = fakeRoomService();
    const labels = new Map([['studio-desk', 'the studio desk']]);
    const runtime = createLiveKitRuntime({ rooms, timers: time.timers, labelOf: (id) => labels.get(id) });
    const worker = new FakeVoiceWorker();
    const conversation = createScriptedConversation(() => ({
      say: 'Let me put you through.',
      outcome: { action: { type: 'forward', targetId: 'studio-desk' }, cause: 'decision' },
    }));
    const events: RuntimeEvent[] = [];
    runtime.bindLink('call-1', worker.link, 'talk-example-1');
    await runtime.attach({ sessionId: 'call-1', contact: CONTACT, conversation, onEvent: (e) => events.push(e) });
    const session = runtime.session('call-1');
    const ended = session?.done.then((end) => conversation.finish(end.how));

    worker.say('I would like to book a session.');
    await settle();
    await ended;

    expect(worker.spoken()).toEqual([
      'Let me put you through.',
      'I would connect you to the studio desk now. This is a local test, so no call is placed.',
    ]);
    expect(worker.spoken().join(' ')).not.toContain(FICTIONAL_NUMBER);
    expect(worker.spoken().join(' ')).not.toMatch(/\d{3}/);
    expect(conversation.finished).toEqual([
      { by: 'forward_result', result: { targetId: 'studio-desk', mode: 'simulated', reached: 'unknown' } },
    ]);
    // The worker was only told to speak and hang up: no dial, no transfer, no other room.
    expect(new Set(worker.received.map((m) => m.t))).toEqual(new Set(['chunk', 'turn_done', 'hangup']));
    expect(rooms.deleted).toEqual(['talk-example-1']);
    expect(events).toEqual([{ type: 'ended', by: 'engine' }]);
  });

  it('a target with no label is not named', () => {
    expect(simulatedForwardLine(undefined)).toBe(
      'I would connect you to the right person now. This is a local test, so no call is placed.',
    );
  });
});
