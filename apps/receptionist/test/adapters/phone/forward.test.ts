// S1.95: a fit caller is forwarded. The dial goes to the number resolved from the operator's
// settings, the operator's leg asks for a key, and the accept key gives `forwarded`, cold, reached.
import { describe, expect, it } from 'vitest';
import { PhoneChannelError } from '../../../src/adapters/channel/phone-twilio/handlers.js';
import { scriptedLlm } from '../../../src/channels/scripted.js';
import { FICTIONAL_E164 } from '../../screening/fixtures.js';
import { findAll, TEST_PUBLIC_URL, TEST_ROUTE_ID } from '../../support/fake-carrier.js';
import { FAKE_NUMBER } from '../../support/fake-relay.js';
import { fixtureDecisions, phoneRig } from './helpers.js';

const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];

describe('phone channel forward (S1.95)', () => {
  it('fit caller is forwarded after whisper accept', async () => {
    const rig = phoneRig({
      llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')),
      settings: { numberE164: FAKE_NUMBER },
    });
    const call = await rig.carrier.call();
    const relay = await call.connect();
    await call.say(...CALLER_LINES);

    // The engine proposed the forward: the closing line, then `end` with the target id and no number.
    expect(relay.spoken().at(-1)).toMatch(/put you through/);
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'studio-desk' });
    expect(relay.closeCode).toBe(1000);
    expect(JSON.stringify(relay.sent)).not.toContain(FICTIONAL_E164.slice(1));

    // The action webhook answers with a dial to the number in the operator's settings.
    await call.sessionEnded();
    const dial = call.dial;
    expect(dial?.number.text).toBe(FICTIONAL_E164);
    expect(dial?.node.attrs).toMatchObject({
      answerOnBridge: 'true',
      action: `${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/dial-result`,
      method: 'POST',
    });
    // The operator's phone shows the caller's own number (s11-one-phone).
    expect(dial?.node.attrs.callerId).toBeUndefined();
    expect(dial?.number.attrs.url).toBe(`${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/whisper?call=${call.callSid}`);
    // Nothing is recorded while the operator's phone rings.
    expect(rig.outcomes).toEqual([]);

    // The operator's leg asks for a key; pressing it lets the bridge proceed.
    const operator = await call.operator({ kind: 'accept' });
    const gather = operator.whisper?.twiml ? findAll(operator.whisper.twiml, 'Gather')[0] : undefined;
    expect(gather?.attrs).toMatchObject({ numDigits: '1', input: 'dtmf' });
    expect(gather && findAll(gather, 'Say')[0]?.text).toMatch(/^A call from .+; press 1 to take it\.$/);
    expect(operator.whisper?.twiml?.children.map((c) => c.name)).toEqual(['Gather', 'Hangup']);
    expect(operator.pressed?.twiml?.children).toEqual([]);
    expect(operator.bridged).toBe(true);

    expect(rig.outcomes.map((entry) => entry.outcome)).toEqual([
      { kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes' },
    ]);

    // The call stays in the table while it is bridged, and leaves when the carrier reports its end.
    expect(rig.channel.activeCalls()).toBe(1);
    const after = await call.bridgedCallEnds();
    expect(after.twiml?.children.map((c) => c.name)).toEqual(['Hangup']);
    expect(rig.channel.activeCalls()).toBe(0);
    expect(rig.outcomes).toHaveLength(1);
    await rig.stop();
  });

  it('a plain dial forwards on the carrier’s word when the whisper is off', async () => {
    const rig = phoneRig({
      llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')),
      settings: { whisperAccept: false },
    });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);
    expect(call.dial?.number.attrs.url).toBeUndefined();
    expect(call.dial?.node.attrs.callerId).toBeUndefined();

    await call.dialResult('completed', { DialBridged: 'true' });
    expect(rig.outcomes.map((entry) => entry.outcome)).toEqual([
      { kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes' },
    ]);
    expect(rig.channel.activeCalls()).toBe(0);
  });

  it('forward() is cold only and needs a call that is waiting for it', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')) });
    const target = { id: 'studio-desk', label: 'Studio desk', e164: FICTIONAL_E164 };
    await expect(rig.channel.forward('phone-0001', target, 'warm')).rejects.toMatchObject({
      name: 'PhoneChannelError',
      kind: 'unsupported',
    });
    await expect(rig.channel.forward('phone-0001', target, 'cold')).rejects.toBeInstanceOf(PhoneChannelError);

    // With a call waiting, it resolves with what the operator did.
    const call = await rig.carrier.call();
    await call.connect();
    await call.say(...CALLER_LINES);
    const result = rig.channel.forward('phone-0001', target, 'cold');
    await call.sessionEnded();
    expect(call.dial).toBeUndefined();
    rig.time.elapse(120_000);
    await expect(result).resolves.toEqual({ targetId: 'studio-desk', mode: 'cold', reached: 'no' });
    expect(rig.channel.activeCalls()).toBe(0);
  });

  it('a repeated delivery of a webhook gets the same answer and starts nothing twice', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')) });
    const call = await rig.carrier.call();
    const again = await rig.carrier.post('voice', { CallSid: call.callSid, From: '+15555550101' });
    expect(again.body).toBe(call.answer.body);
    expect(rig.channel.activeCalls()).toBe(1);

    const relay = await call.connect();
    await call.say(...CALLER_LINES);
    const params = { CallSid: call.callSid, HandoffData: JSON.stringify(relay.handoff()) };
    const first = await rig.carrier.post('action', params);
    const second = await rig.carrier.post('action', params);
    expect(first.twiml && findAll(first.twiml, 'Dial')).toHaveLength(1);
    expect(second.body).toBe(first.body);
  });
});
