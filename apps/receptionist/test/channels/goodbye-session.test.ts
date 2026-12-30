// PANT-4295: the voice sessions' own clocks after a goodbye. The line stays open, closes after the quiet without a second
// goodbye, and a caller who goes on is still on it. Turn by turn (carrier speech) and on live speech, on fakes.
import { firstNumberLimits, GOODBYE_WAIT_MS, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createCarrierSpeechRuntime } from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { baseConfig } from '../screening/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { FakeRelayClient, settle } from '../support/fake-relay.js';
import { liveRig } from '../support/gemini-live-rig.js';
import { fakeClock } from '../support/scripted-conversation.js';

const BYE: TurnDecision = { say: 'Goodbye.', action: { type: 'end', reason: 'completed' } };

async function phone() {
  const { clock, timers, elapse } = fakeClock();
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [] });
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => recordingModel([BYE, { say: 'Yes, on Friday.', action: null }]),
    clock,
    newId: () => 'bye-1',
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
  });
  const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
  const live = await host.begin({ channelSessionRef: 'call-1', contact });
  const runtime = createCarrierSpeechRuntime({ clock, timers, log: { warn: () => {} } });
  const relay = new FakeRelayClient();
  runtime.bindSocket(live.sessionId, relay.socket);
  await runtime.attach({ sessionId: live.sessionId, contact, conversation: live, onEvent: () => {} });
  relay.setup();
  const wait = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += 250) {
      elapse(250);
      await settle();
    }
  };
  const says = async (line: string) => {
    relay.say(line);
    await wait(500);
  };
  return { live, relay, wait, says };
}

describe('turn by turn', () => {
  it('closes after the quiet, with one goodbye', async () => {
    const { relay, wait, says } = await phone();
    await says('Hello. Thanks, bye.');
    expect(relay.spoken()).toEqual(['Goodbye.']);
    await wait(GOODBYE_WAIT_MS - 1500);
    expect(relay.isOpen()).toBe(true);
    await wait(4000);
    expect(relay.isOpen()).toBe(false);
    expect(relay.spoken()).toEqual(['Goodbye.']);
    expect(relay.handoff()).toBeDefined();
  });

  it('stays open for a caller who goes on', async () => {
    const { relay, wait, says } = await phone();
    await says('Hello. Thanks, bye.');
    await wait(3000);
    await says('Oh, are you open on Friday?');
    expect(relay.spoken()).toEqual(['Goodbye.', 'Yes, on Friday.']);
    await wait(GOODBYE_WAIT_MS);
    expect(relay.isOpen()).toBe(true);
  });
});

describe('sound after a goodbye, turn by turn', () => {
  const sound = async (call: Awaited<ReturnType<typeof phone>>, seconds: number) => {
    for (let i = 0; i < seconds; i += 1) {
      call.relay.raw(JSON.stringify({ type: 'sound' }));
      await call.wait(1000);
    }
  };

  it('does not close on a caller who is already speaking', async () => {
    const call = await phone();
    await call.says('Hello. Thanks, bye.');
    await call.wait(3000);
    await sound(call, 6);
    expect(call.relay.isOpen()).toBe(true);
    await call.says('Oh, are you open on Friday?');
    expect(call.relay.spoken()).toEqual(['Goodbye.', 'Yes, on Friday.']);
  });

  it('a radio does not keep the call open', async () => {
    const call = await phone();
    await call.says('Hello. Thanks, bye.');
    await sound(call, 9);
    expect(call.relay.isOpen()).toBe(true);
    // The goodbye itself takes a second or so to say; then 5 seconds, and 10 more at most.
    await sound(call, 9);
    expect(call.relay.isOpen()).toBe(false);
    expect(call.relay.spoken()).toEqual(['Goodbye.']);
  });
});

describe('on live speech', () => {
  const onLeaving = () => ({ type: 'end', reason: 'caller_request' }) as const;

  it('closes after the quiet, with the one goodbye of the model', async () => {
    const rig = await liveRig({ onLeaving });
    rig.fake.latest().hear('Thanks, bye.');
    void rig.fake.latest().reply('Goodbye, and thank you.');
    await rig.advance(GOODBYE_WAIT_MS - 500);
    expect(rig.governor.outcome()).toBeUndefined();
    await rig.advance(6000);
    expect(rig.governor.outcome()?.action).toEqual(onLeaving());
    expect(rig.ttsLines).toEqual([]);
    expect(rig.events.filter((event) => event.type === 'ended')).toHaveLength(1);
  });

  it('stays open for a caller who goes on, and says nothing to one who asked for a moment', async () => {
    const rig = await liveRig({ onLeaving });
    rig.fake.latest().hear('Bye Lena, hang on.');
    void rig.fake.latest().reply('Goodbye, and thank you.');
    await rig.advance(GOODBYE_WAIT_MS + 3000);
    expect(rig.governor.outcome()).toBeUndefined();
    expect(rig.phone.heard()).toEqual([]);
    rig.fake.latest().hear('Sorry, I am back.');
    void rig.fake.latest().reply('Good. What is it about?');
    await rig.advance(GOODBYE_WAIT_MS + 3000);
    expect(rig.governor.outcome()).toBeUndefined();
    expect(rig.phone.heard().map((one) => one.text)).toEqual(['Good. What is it about?']);
  });
});
