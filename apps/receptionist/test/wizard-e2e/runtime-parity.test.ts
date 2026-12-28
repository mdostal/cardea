// S1.128: the shared conversation fixtures, replayed with one scripted model through the three
// paths a receptionist is reached on: the console, the carrier's speech (the phone channel over a
// fake carrier and relay) and the LiveKit bridge (a fake voice worker). Each fixture ends in the
// same kind of outcome on every path, because every path runs the same host, engine and gate.
import type { ContactRef } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLiveKitRuntime } from '../../src/adapters/voice-runtime/livekit/runtime.js';
import { type ConvoScript, createScriptedHost, loadConvoScript, scriptedLlm } from '../../src/channels/scripted.js';
import type { CallOutcome } from '../../src/contracts/index.js';
import { phoneRig } from '../adapters/phone/helpers.js';
import { baseConfig } from '../screening/fixtures.js';
import { settle } from '../support/fake-relay.js';
import { FakeVoiceWorker, fakeRoomService } from '../support/fake-voice-link.js';
import { conversationFixture, fakeClock, runScriptedConversation } from '../support/scripted-conversation.js';

const FIXTURES = ['fit-forward.convo.yaml', 'no-fit-message.convo.yaml', 'caller-hangs-up.convo.yaml'];
const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-parity-1', assurance: 'claimed' });

async function onConsole(script: ConvoScript): Promise<CallOutcome> {
  return (await runScriptedConversation(script)).outcome;
}

/** The phone channel on the carrier-speech runtime, driven by the fake carrier and its relay. */
async function onCarrierSpeech(script: ConvoScript): Promise<CallOutcome> {
  const rig = phoneRig({ llm: scriptedLlm(script.model) });
  const call = await rig.carrier.call();
  const relay = await call.connect();
  await call.say(...script.caller);
  if (relay.handoff() === undefined) {
    // The script ran out with the conversation still open: the caller hangs up.
    await call.hangUp();
  } else {
    await call.sessionEnded();
    if (call.dial !== undefined) await call.operator({ kind: 'accept' });
  }
  expect(rig.outcomes).toHaveLength(1);
  const outcome = rig.outcomes[0]?.outcome as CallOutcome;
  await rig.stop();
  return outcome;
}

/** The LiveKit runtime's bridge over a fake voice worker, on the same scripted host as the console. */
async function onLiveKit(script: ConvoScript): Promise<CallOutcome> {
  const config = baseConfig();
  const labels = new Map(config.forwardTargets.map((target) => [target.id, target.label]));
  const { host } = createScriptedHost(script, { config, write: () => {} });
  const runtime = createLiveKitRuntime({
    rooms: fakeRoomService(),
    timers: fakeClock().timers,
    labelOf: (id) => labels.get(id),
  });
  const worker = new FakeVoiceWorker();
  const conversation = await host.begin({ channelSessionRef: 'talk-parity-1', contact: CONTACT });
  runtime.bindLink(conversation.sessionId, worker.link, 'talk-parity-1');
  await runtime.attach({ sessionId: conversation.sessionId, contact: CONTACT, conversation, onEvent: () => {} });
  const session = runtime.session(conversation.sessionId);
  if (session === undefined) throw new Error('the LiveKit session did not attach');
  const finished = session.done.then((end) => conversation.finish(end.how));
  for (const line of script.caller) {
    if (!worker.isOpen()) break;
    // As the real worker reports it: the caller speaks, the transcript arrives, the reply is spoken.
    worker.speaking('caller', true);
    worker.speaking('caller', false);
    worker.say(line);
    worker.speaking('agent', true);
    await settle();
    if (worker.isOpen()) worker.speaking('agent', false);
  }
  if (worker.isOpen()) worker.hangUp();
  const outcome = await finished;
  await runtime.dispose();
  return outcome;
}

describe('one conversation, three paths (S1.128)', () => {
  it('same fixtures, same outcomes on every path', async () => {
    for (const name of FIXTURES) {
      const script = await loadConvoScript(conversationFixture(name));
      const paths = {
        console: await onConsole(script),
        carrierSpeech: await onCarrierSpeech(script),
        liveKit: await onLiveKit(script),
      };
      const kinds = Object.fromEntries(Object.entries(paths).map(([path, outcome]) => [path, outcome.kind]));
      const expected = script.expect?.outcome;
      expect(kinds, name).toEqual({ console: expected, carrierSpeech: expected, liveKit: expected });

      // Beyond the kind: a forward goes to the same target and a message is taken for the same reason.
      // How the forward was carried out differs by path: only the phone dials; the others simulate it.
      const [first, ...rest] = Object.values(paths);
      for (const other of rest) {
        if (first?.kind === 'forwarded' && other.kind === 'forwarded') expect(other.targetId).toBe(first.targetId);
        if (first?.kind === 'message_taken' && other.kind === 'message_taken') expect(other.why).toBe(first.why);
        if (first?.kind === 'ended' && other.kind === 'ended') expect(other.why).toBe(first.why);
      }
      if (paths.carrierSpeech.kind === 'forwarded') {
        expect(paths.carrierSpeech.mode).toBe('cold');
        expect(paths.console).toMatchObject({ mode: 'simulated' });
        expect(paths.liveKit).toMatchObject({ mode: 'simulated' });
      }
    }
  });
});
