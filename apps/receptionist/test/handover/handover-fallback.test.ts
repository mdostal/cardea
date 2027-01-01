// S12.12 (D92 point 6): push is never the only route for a caller who asks for the operator. The
// receptionist says it is fetching the operator, waits `handover.wait_seconds` for a paired device to
// take the conversation, and otherwise takes a message as on a failed forward.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { HandoverRing } from '../../src/contracts/push.js';
import { forwardFailedLine } from '../../src/phone/wiring.js';
import { handoverFetchingLine } from '../../src/takeover/live-handover.js';
import { messageOutput, type OperatorOutput } from '../../src/takeover/service.js';
import { OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

const FORWARD: TurnDecision = {
  say: 'Connecting you now.',
  facts: { name: 'Alex Example', company: 'Northwind Press' },
  action: { type: 'forward', targetId: 'studio-desk' },
};
const MESSAGE: TurnDecision = {
  say: 'Thank you, I will pass that on.',
  action: { type: 'take_message', message: { callerName: 'Alex Example', reason: 'the proofs' } },
} as TurnDecision;

function handoverRig(answers: TurnDecision[], ring: HandoverRing = 'app', output?: OperatorOutput) {
  const notified: string[] = [];
  const rig = takeoverRig({
    answer: () => answers.shift() ?? { say: 'Anything else?', action: null },
    ...(output === undefined ? {} : { output }),
    handover: {
      ring: async () => ring,
      applies: async () => true,
      notify: (sessionId) => void notified.push(sessionId),
      waitSeconds: async () => 20,
    },
  });
  const states = () => rig.ofType('handover.state').map((e) => e.data.state);
  return { rig, notified, states };
}

describe('a live handover (S12.12)', () => {
  it('with no device taking the conversation in time, the receptionist takes a message', async () => {
    const { rig, notified, states } = handoverRig([FORWARD, MESSAGE]);
    const call = await rig.begin();

    // The caller hears the fetching line instead of the forward; nothing is put through.
    expect(await call.say('I am Alex Example from Northwind Press, put me through to the operator.')).toEqual([
      handoverFetchingLine(rig.config),
    ]);
    expect(notified).toEqual([call.sessionId]);
    expect(states()).toEqual(['waiting']);
    expect(rig.forwarded).toEqual([]);
    expect(call.live.outcome()).toBeUndefined();

    // Just short of the wait nothing changes; at the wait the receptionist offers to take a message.
    rig.time.elapse(19_999);
    await settled();
    expect(rig.voice.spoken).toEqual([]);
    rig.time.elapse(1);
    for (let i = 0; i < 5; i += 1) await settled();
    expect(rig.voice.spoken.map((s) => s.text)).toEqual([forwardFailedLine(rig.config)]);

    expect(await call.say('Please tell them the proofs are ready.')).toEqual(['Thank you, I will pass that on.']);
    expect(call.live.outcome()?.action.type).toBe('take_message');
    const outcome = await call.live.finish({ by: 'engine' });
    expect(outcome).toMatchObject({ kind: 'message_taken', why: 'forward_failed' });
    expect(states()).toEqual(['waiting', 'message_taken']);
    expect(rig.forwarded).toEqual([]);
  });

  it('a caller who hangs up is a put-through nobody took, with what they said, and one a device took is not (PANT-4292)', async () => {
    for (const waited of [5_000, 20_000]) {
      const { rig } = handoverRig([FORWARD]);
      const call = await rig.begin();
      await call.say('I am Alex Example from Northwind Press, put me through.');
      rig.time.elapse(waited);
      for (let i = 0; i < 5; i += 1) await settled();
      expect(await call.live.finish({ by: 'caller_hung_up' })).toMatchObject({
        kind: 'message_taken',
        why: 'forward_failed',
      });
      expect(rig.ofType('session.ended').at(-1)?.data).toMatchObject({
        endedBy: 'forward_result',
        outcome: 'message_taken',
      });
    }
    const { rig } = handoverRig([FORWARD]);
    const call = await rig.begin();
    await call.say('I am Alex Example from Northwind Press, put me through.');
    await rig.service.take(call.sessionId, OPERATOR);
    await call.live.finish({ by: 'caller_hung_up' });
    expect(rig.ofType('session.ended').at(-1)?.data).toMatchObject({ endedBy: 'caller_hung_up', outcome: 'ended' });
  });

  it('a device that takes the conversation within the wait has the caller', async () => {
    const { rig, states } = handoverRig([FORWARD]);
    const call = await rig.begin();
    await call.say('I am Alex Example from Northwind Press, put me through.');
    rig.time.elapse(5_000);
    await rig.service.take(call.sessionId, OPERATOR);
    expect(states()).toEqual(['waiting', 'taken']);

    // The wait passes without a fallback: the operator has the caller.
    rig.time.elapse(60_000);
    for (let i = 0; i < 5; i += 1) await settled();
    expect(rig.voice.spoken).toEqual([]);
    expect(await call.say('Hello?')).toEqual([]);
    await rig.service.say(call.sessionId, 'Hi Alex, I am here.', OPERATOR);
    expect(rig.voice.spoken.map((s) => s.text)).toEqual(['Hi Alex, I am here.']);
  });

  it('without a device to ask, the forward goes ahead as before', async () => {
    const rig = takeoverRig({
      answer: () => FORWARD,
      handover: { applies: async () => false, notify: () => {}, waitSeconds: async () => 20 },
    });
    const call = await rig.begin();
    expect(await call.say('I am Alex Example from Northwind Press, put me through.')).toEqual(['Connecting you now.']);
    expect(call.live.outcome()?.action).toEqual({ type: 'forward', targetId: 'studio-desk' });
    expect(rig.ofType('handover.state')).toEqual([]);
  });

  it('with the phone chosen, the forward goes ahead though a device could be asked (PANT-3653)', async () => {
    const { rig, notified, states } = handoverRig([FORWARD], 'phone');
    const call = await rig.begin();
    expect(await call.say('I am Alex Example from Northwind Press, put me through.')).toEqual(['Connecting you now.']);
    expect(call.live.outcome()?.action).toEqual({ type: 'forward', targetId: 'studio-desk' });
    expect(call.live.signal.aborted).toBe(true);
    expect(notified).toEqual([]);
    expect(states()).toEqual([]);
  });

  it('with the app and then the phone, the forward goes ahead once the wait is over (PANT-3653)', async () => {
    const { rig, notified, states } = handoverRig([FORWARD], 'app_then_phone');
    const call = await rig.begin();
    await call.say('I am Alex Example from Northwind Press, put me through.');
    expect(notified).toEqual([call.sessionId]);
    rig.time.elapse(19_999);
    expect(call.live.outcome()).toBeUndefined();
    expect(call.live.signal.aborted).toBe(false);
    rig.time.elapse(1);
    expect(call.live.signal.aborted).toBe(true);
    expect(call.live.outcome()).toMatchObject({
      action: { type: 'forward', targetId: 'studio-desk' },
      finalLine: rig.config.closingLines.forwarded,
    });
    expect(states()).toEqual(['waiting', 'phone']);
    // Too late to take it here: it is on its way to the phone.
    await expect(rig.service.take(call.sessionId, OPERATOR)).rejects.toMatchObject({ code: 'not_live' });
    const outcome = await call.live.finish({
      by: 'forward_result',
      result: { mode: 'cold', targetId: 'studio-desk', reached: 'yes' },
    });
    expect(outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
    expect(states()).toEqual(['waiting', 'phone', 'ended']);
    expect(rig.transcript.at(-1)).toBe(`model: ${rig.config.closingLines.forwarded}`);
  });

  it('a device that took the call and let go of it leaves a message, not a ringing phone (PANT-3653)', async () => {
    const { rig, states } = handoverRig([FORWARD, MESSAGE], 'app_then_phone');
    const call = await rig.begin();
    await call.say('I am Alex Example from Northwind Press, put me through.');
    await rig.service.take(call.sessionId, OPERATOR);
    rig.time.elapse(30_000);
    expect(states()).toEqual(['waiting', 'taken']);
    await rig.service.release(call.sessionId, OPERATOR);
    for (let i = 0; i < 5; i += 1) await settled();
    expect(rig.voice.spoken.map((s) => s.text)).toEqual([forwardFailedLine(rig.config)]);
    expect(call.live.outcome()).toBeUndefined();
  });

  it('a channel that cannot ring a phone asks the device whatever is chosen (PANT-3653)', async () => {
    for (const ring of ['phone', 'app_then_phone'] as const) {
      const { rig, notified, states } = handoverRig([FORWARD, MESSAGE], ring, messageOutput({ send: async () => {} }));
      const call = await rig.begin();
      await call.say('I am Alex Example from Northwind Press, put me through.');
      expect(notified, ring).toEqual([call.sessionId]);
      rig.time.elapse(20_000);
      for (let i = 0; i < 5; i += 1) await settled();
      expect(states(), ring).toEqual(['waiting']);
      expect(call.live.outcome(), ring).toBeUndefined();
    }
  });
});
