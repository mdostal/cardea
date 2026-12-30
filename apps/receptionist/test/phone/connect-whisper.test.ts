// S11.13 (s11-one-phone): a fit caller is connected to the operator's one phone. The operator hears
// a whisper first, with the name and reason the caller gave; key 1 joins them and the operator's
// phone shows the caller's own number; a decline or no answer ends in a message. Fake carrier only.
import { describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { CALLER_ID_KEPT, JOIN_KEY, whisperLine } from '../../src/phone/connect-whisper.js';
import { fixtureDecisions, phoneRig } from '../adapters/phone/helpers.js';
import { FICTIONAL_E164 } from '../screening/fixtures.js';
import { type FakeCall, findAll, type OperatorMove } from '../support/fake-carrier.js';
import { FAKE_CALLER, FAKE_NUMBER } from '../support/fake-relay.js';

const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];
/** After a failed connect the model tries again; in message-only mode that becomes a message. */
const TRIES_AGAIN = {
  say: 'Let me try the studio desk again for you.',
  action: { type: 'forward' as const, targetId: 'studio-desk' },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};
const WHISPER =
  'A call from Riley Sample with Example Publishing about book design project next month; press 1 to take it.';

async function fitCall(): Promise<{ rig: ReturnType<typeof phoneRig>; call: FakeCall }> {
  const rig = phoneRig({
    llm: scriptedLlm([...(await fixtureDecisions('fit-forward.convo.yaml')), TRIES_AGAIN]),
    settings: { numberE164: FAKE_NUMBER },
  });
  const call = await rig.carrier.call({ from: FAKE_CALLER });
  await call.connect();
  await call.say(...CALLER_LINES);
  await call.sessionEnded();
  return { rig, call };
}

describe('connect with a whisper (S11.13)', () => {
  it('keeps an apostrophe inside a word and drops the closing stop', () => {
    expect(whisperLine({ company: "O'Hara Tools", reason: "Riley's interview starts now." })).toBe(
      'A call from a caller with O’Hara Tools about Riley’s interview starts now; press 1 to take it.',
    );
  });

  it('the whisper names the caller and the reason, and plays before anyone is joined', async () => {
    const { rig, call } = await fitCall();
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);
    expect(rig.outcomes).toEqual([]);

    const operator = await call.operator({ kind: 'accept' });
    const first = operator.whisper?.twiml?.children[0];
    expect(first?.name).toBe('Gather');
    expect(first?.attrs).toMatchObject({ numDigits: '1', input: 'dtmf' });
    expect(first && findAll(first, 'Say').map((s) => s.text)).toEqual([WHISPER]);
    expect(
      whisperLine({ name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' }),
    ).toBe(WHISPER);
    await rig.stop();
  });

  it(`key ${JOIN_KEY} joins the operator with the caller's own number shown`, async () => {
    const { rig, call } = await fitCall();
    // No callerId on the dial: the carrier presents the inbound caller's number.
    expect(call.dial?.node.attrs.callerId).toBeUndefined();
    expect(CALLER_ID_KEPT['channel.phone-twilio']?.kept).toBe(true);
    expect(CALLER_ID_KEPT['channel.phone-plivo']?.kept).toBe(true);

    const operator = await call.operator({ kind: 'accept' });
    expect(operator.bridged).toBe(true);
    expect(rig.outcomes.map((entry) => entry.outcome)).toEqual([
      { kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes' },
    ]);
    await rig.stop();
  });

  const misses: { case: string; move: OperatorMove }[] = [
    { case: 'another key', move: { kind: 'decline', digit: '2' } },
    { case: 'no key at all', move: { kind: 'decline' } },
    { case: 'no answer', move: { kind: 'unreached', status: 'no-answer' } },
    { case: 'busy', move: { kind: 'unreached', status: 'busy' } },
  ];
  for (const miss of misses) {
    it(`${miss.case} ends in a message, never a join`, async () => {
      const { rig, call } = await fitCall();
      const operator = await call.operator(miss.move);
      expect(operator.bridged).toBe(false);
      // The caller goes back to the receptionist, which can now only take a message.
      expect(call.relayParameters).toEqual({ mode: 'message_only' });
      expect(rig.outcomes).toEqual([]);
      const again = await call.connect();
      await call.say('Please ask them to call me back about the book project.');
      expect(again.handoff()).toEqual({ v: 1, kind: 'message' });
      await call.sessionEnded();
      expect(rig.carrier.answers.flatMap((a) => (a.twiml ? findAll(a.twiml, 'Dial') : []))).toHaveLength(1);
      expect(rig.outcomes).toHaveLength(1);
      expect(rig.outcomes[0]?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
      await rig.stop();
    });
  }
});
