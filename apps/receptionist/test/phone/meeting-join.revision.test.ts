// J3.136: a settings change builds a new channel while a meeting is on. The meeting's requests are still
// answered by the channel that placed the call; a new caller is taken by the new one.
import { describe, expect, it } from 'vitest';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { dialRig, settle } from './meeting-rig.js';

const LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];

describe('a settings change during a meeting (J3.136)', () => {
  it('a settings change does not strand the meeting', async () => {
    const rig = dialRig({ decisions: await fixtureDecisions('fit-forward.convo.yaml') });
    const run = await rig.meet();
    const call = rig.twilio.last().call;
    if (call === undefined) throw new Error('the receptionist is not in the meeting');

    // The change: the next request of the carrier reaches a new channel, and the old one is let go.
    const next = rig.build({ whisperAccept: false });
    let drained = false;
    const stopping = rig.release().then(() => {
      drained = true;
    });
    await settle(10);
    expect(drained).toBe(false);
    expect(call.relay?.isOpen()).toBe(true);

    // The meeting goes on: it speaks, forwards with the old channel's question, and ends.
    await call.say(...LINES);
    await call.sessionEnded();
    expect(call.dial?.number.attrs.url).toContain('step=whisper');

    // Meanwhile a caller dials the number: the new channel takes the call.
    const inbound = await rig.carrier.call();
    expect(inbound.relayNode).toBeDefined();
    expect(next.channel.activeCalls()).toBe(1);
    expect(rig.channel.activeCalls()).toBe(1);

    const operator = await call.operator({ kind: 'accept' });
    expect(operator.bridged).toBe(true);
    await call.bridgedCallEnds();
    expect(await run.done).toMatchObject({ state: 'ended', reason: 'handed_over' });
    expect(rig.outcomes[0]?.outcome).toMatchObject({ kind: 'forwarded', reached: 'yes' });
    expect((await rig.twilio.last().status('completed')).status).toBe(204);
    expect(rig.carrier.answers.filter((answer) => answer.status !== 200 && answer.status !== 204)).toEqual([]);

    // Only now is the old channel done; the new one still has its caller.
    await stopping;
    expect(drained).toBe(true);
    expect(next.channel.activeCalls()).toBe(1);
    await next.stop();
  });

  it('a join the new channel is asked for goes out from the new one', async () => {
    const rig = dialRig();
    const next = rig.build();
    await rig.stop();
    expect(rig.twilio.calls).toEqual([]);
    expect(next.channel.canJoin({ platform: 'zoom', displayName: 'Example Desk (AI assistant)' })).toBe(false);
    await next.stop();
  });
});
