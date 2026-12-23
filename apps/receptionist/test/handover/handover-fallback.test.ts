// S12.12 (D92 point 6): push is never the only route for a caller who asks for the operator. The
// receptionist says it is fetching the operator, waits `handover.wait_seconds` for a paired device to
// take the conversation, and otherwise takes a message as on a failed forward.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { forwardFailedLine } from '../../src/phone/wiring.js';
import { handoverFetchingLine } from '../../src/takeover/live-handover.js';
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

function handoverRig(answers: TurnDecision[]) {
  const notified: string[] = [];
  const rig = takeoverRig({
    answer: () => answers.shift() ?? { say: 'Anything else?', action: null },
    handover: {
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
});
