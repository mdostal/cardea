// J3.49: a meeting whose screening ends in a forward: the operator's phone is put into the meeting on
// the receptionist's own leg, which lasts as long as they stay; if nobody takes it, a message is taken.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { MEETING_FORWARD_LINE, MEETING_WHISPER_LINE } from '../../src/adapters/channel/phone-twilio/meeting.js';
import { meetingForwardFailedLine, meetingOpening } from '../../src/meetings/behaviour/lines.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { FICTIONAL_E164 } from '../screening/fixtures.js';
import { eventually, findAll } from '../support/fake-carrier.js';
import { OWN_NUMBER } from '../support/fake-meeting-dial.js';
import { dialRig, MAX_MINUTES, settle } from './meeting-rig.js';

const LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];
const NAMES = { receptionistName: 'Example Desk', answersFor: 'Example Studio' };
const ANNOUNCEMENT = meetingOpening(NAMES, { notes: true, audio: false }, true);

/** What the model says once the operator did not come: it still tries to put somebody through. */
const INSISTS_ON_FORWARD: TurnDecision = {
  say: 'Let me try the studio desk again for you.',
  action: { type: 'forward', targetId: 'studio-desk' },
  facts: { name: 'Riley Sample', company: 'Example Publishing', reason: 'book design project next month' },
};

/** A meeting whose screening has just ended in a forward, up to the carrier being told to ring the operator. */
async function putThrough(settings = {}) {
  const decisions = [...(await fixtureDecisions('fit-forward.convo.yaml')), INSISTS_ON_FORWARD];
  const rig = dialRig({ decisions, settings });
  const run = await rig.meet();
  const leg = rig.twilio.last();
  const call = leg.call;
  const relay = call?.relay;
  if (call === undefined || relay === undefined) throw new Error('the receptionist is not in the meeting');
  expect(relay.spoken()).toEqual([ANNOUNCEMENT]);
  await call.say(...LINES);
  expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'studio-desk' });
  await call.sessionEnded();
  return { rig, run, leg, call };
}

describe('forwarding in a meeting (J3.49)', () => {
  it('forward brings the operator into the meeting', async () => {
    const { rig, run, leg, call } = await putThrough();
    let over = false;
    void run.done.then(() => {
      over = true;
    });

    // The meeting hears a fixed line first, then the operator's phone rings on the same leg.
    const steps = call.answer.twiml?.children ?? [];
    expect(steps.map((node) => node.name)).toEqual(['Say', 'Dial']);
    expect(steps[0]?.text).toBe(MEETING_FORWARD_LINE);
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);
    expect(call.dial?.node.attrs.callerId).toBe(OWN_NUMBER);
    expect(rig.twilio.calls).toHaveLength(1);

    const operator = await call.operator({ kind: 'accept' });
    const prompt = operator.whisper?.twiml ? findAll(operator.whisper.twiml, 'Say')[0]?.text : undefined;
    expect(prompt).toBe(MEETING_WHISPER_LINE);
    expect(prompt).toMatch(/meeting/);
    expect(prompt).not.toMatch(/\bcall\b/);
    expect(operator.bridged).toBe(true);
    await settle(10);

    // The carrier's own limit is raised, and neither the meeting's end nor its silence ends the leg now.
    const raised = rig.twilio.http.calls('call.update').map((req) => Number(req.data.TimeLimit));
    expect(raised).toHaveLength(1);
    expect(raised[0]).toBeGreaterThan(MAX_MINUTES * 60 + 3600);
    await rig.elapse((MAX_MINUTES + 30) * 60_000);
    expect(over).toBe(false);
    expect(rig.twilio.hangUps()).toBe(0);
    expect(rig.channel.activeCalls()).toBe(1);

    // The operator hangs up: the leg and the meeting end, and one record says they were reached.
    const after = await call.bridgedCallEnds();
    expect(after.twiml?.children.map((node) => node.name)).toEqual(['Hangup']);
    expect(await run.done).toEqual({ state: 'ended', reason: 'handed_over', joinerId: 'channel.phone-twilio' });
    expect(rig.outcomes.map((entry) => entry.outcome)).toEqual([
      { kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes' },
    ]);
    await leg.status('completed');
    await rig.stop();
  });

  it.each([
    ['does not answer', { kind: 'unreached', status: 'no-answer' }],
    ['does not press the key', { kind: 'decline' }],
    ['presses another key', { kind: 'decline', digit: '5' }],
  ] as const)('an operator who %s: a message is taken in meeting wording', async (_what, move) => {
    const { rig, run, leg, call } = await putThrough();
    expect((await call.operator(move)).bridged).toBe(false);
    // The relay opens again on the same leg, with no digits this time.
    expect(call.answer.twiml?.children.map((node) => node.name)).toEqual(['Connect']);
    const relay = await call.connect();
    await eventually(() => relay.spoken().length > 0);
    const failed = meetingForwardFailedLine('Example Studio');
    expect(relay.spoken()).toEqual([failed]);
    expect(failed).toMatch(/join this meeting/);
    expect(failed).not.toMatch(/\bcall\b/);

    // That conversation only takes a message: the model's second forward becomes one, and nobody is rung.
    await call.say('Please ask them about the book design project.');
    expect(relay.handoff()).toEqual({ v: 1, kind: 'message' });
    const last = await call.sessionEnded();
    expect(last.twiml?.children.map((node) => node.name)).toEqual(['Hangup']);
    expect(await run.done).toMatchObject({ state: 'ended', reason: 'outcome' });

    // One record for the meeting: the forward nobody took, with the message that was left after it.
    expect(rig.outcomes).toHaveLength(1);
    const [entry] = rig.outcomes;
    expect(entry?.outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    expect(entry?.message?.id).toEqual(expect.any(String));
    expect(entry?.outcome).toMatchObject({ messageId: entry?.message?.id });
    expect(rig.twilio.calls).toHaveLength(1);
    await leg.status('completed');
    await rig.stop();
  });

  it('a plain dial bridges without a key when the question is off', async () => {
    const { rig, run, call } = await putThrough({ whisperAccept: false });
    expect(call.dial?.number.attrs.url).toBeUndefined();
    await call.operator({ kind: 'accept' });
    await call.bridgedCallEnds();
    expect(await run.done).toMatchObject({ state: 'ended' });
    expect(rig.outcomes[0]?.outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
    await rig.stop();
  });

  it('a target the conversation did not choose is never rung', async () => {
    const rig = dialRig({ decisions: await fixtureDecisions('fit-forward.convo.yaml') });
    const run = await rig.meet();
    const call = rig.twilio.last().call;
    await call?.say(...LINES);
    const answer = await call?.sessionEnded({
      HandoffData: JSON.stringify({ v: 1, kind: 'forward', targetId: 'another-desk' }),
    });
    expect(answer?.twiml?.children.map((node) => node.name)).toEqual(['Connect']);
    expect(call?.dial).toBeUndefined();
    await run.leave('operator');
    await run.done;
    await rig.stop();
  });

  it('the operator of the interface can leave while the phone rings', async () => {
    const { rig, run } = await putThrough();
    await run.leave('operator');
    expect(await run.done).toMatchObject({ reason: 'operator' });
    expect(rig.twilio.hangUps()).toBe(1);
    expect(rig.outcomes).toHaveLength(1);
    await rig.stop();
  });
});
