// S1.97: a caller who is not a fit leaves a message. The closing line is spoken, the session ends,
// and the message reaches the outcome sink under the contact id derived from the caller's number.
import { describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../../src/channels/scripted.js';
import { deriveContactId } from '../../../src/contracts/index.js';
import { eventually } from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { fixtureDecisions, phoneRig, TEST_SALT } from './helpers.js';

describe('phone channel message (S1.97)', () => {
  it('non-fit caller leaves a message', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('no-fit-message.convo.yaml')) });
    const call = await rig.carrier.call();
    const relay = await call.connect();
    await call.say(
      'Hi, this is Jordan Example.',
      'I am with Example Retail, we sell garden furniture.',
      'I wanted to offer a supplier discount.',
    );

    // The closing line, then `end`, then the socket closes.
    expect(relay.spoken().at(-1)).toMatch(/pass your message on/);
    expect(relay.sent.at(-1)).toEqual({ type: 'end', handoffData: JSON.stringify({ v: 1, kind: 'message' }) });
    expect(relay.closeCode).toBe(1000);

    const contactId = deriveContactId(TEST_SALT, 'phone', FAKE_CALLER);
    expect(rig.outcomes).toHaveLength(1);
    const [entry] = rig.outcomes;
    expect(entry?.outcome).toMatchObject({ kind: 'message_taken', why: 'no_fit' });
    expect(entry?.contactId).toBe(contactId);
    expect(entry?.message).toMatchObject({
      contactId,
      callerName: 'Jordan Example',
      reason: 'supplier discount offer',
    });
    expect(entry?.outcome).toMatchObject({ messageId: entry?.message?.id });
    expect(JSON.stringify(entry)).not.toContain(FAKE_CALLER.slice(2));

    // The carrier's action webhook finds nothing left to do and no dial.
    const after = await call.sessionEnded();
    expect(after.twiml?.children.map((c) => c.name)).toEqual(['Hangup']);
    expect(rig.channel.activeCalls()).toBe(0);
    expect(rig.outcomes).toHaveLength(1);
    await rig.stop();
  });

  it('a caller who hangs up mid-call is recorded once and the slot is freed', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('no-fit-message.convo.yaml')) });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say('Hi, this is Jordan Example.');
    await call.hangUp();
    expect(rig.outcomes.map((entry) => entry.outcome)).toMatchObject([{ kind: 'message_taken', why: 'no_fit' }]);
    expect(rig.channel.activeCalls()).toBe(0);
    expect(call.answer.twiml?.children.map((c) => c.name)).toEqual(['Hangup']);
  });

  it('a hang-up reported before the socket closes is still a caller hang-up', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('no-fit-message.convo.yaml')) });
    const call = await rig.carrier.call();
    const relay = await call.connect();
    await call.say('Hi, this is Jordan Example.');
    // The carrier sends both signals at once; here the request overtakes the socket's close.
    await call.sessionEnded({ CallStatus: 'completed', SessionStatus: 'completed' });
    relay.hangUp();
    await eventually(() => rig.channel.activeCalls() === 0);
    expect(rig.outcomes.map((entry) => entry.outcome)).toMatchObject([{ kind: 'message_taken', why: 'no_fit' }]);
  });

  it('a relay that fails while the call goes on is not recorded as a hang-up', async () => {
    const rig = phoneRig({ llm: scriptedLlm(await fixtureDecisions('no-fit-message.convo.yaml')) });
    const call = await rig.carrier.call();
    await call.connect();
    await call.say('Hi, this is Jordan Example.');
    await call.sessionEnded({ CallStatus: 'in-progress', SessionStatus: 'failed' });
    expect(rig.outcomes.map((entry) => entry.outcome)).not.toContainEqual({ kind: 'ended', why: 'caller_hung_up' });
    await rig.stop();
  });

  it('a call whose relay never opens is released by the sweep', async () => {
    const rig = phoneRig();
    await rig.carrier.call();
    expect(rig.channel.activeCalls()).toBe(1);
    rig.time.elapse(29_000);
    expect(rig.channel.activeCalls()).toBe(1);
    rig.time.elapse(2_000);
    expect(rig.channel.activeCalls()).toBe(0);
    expect(rig.time.activeTimers()).toBe(0);
    expect(rig.outcomes).toEqual([]);
  });
});
