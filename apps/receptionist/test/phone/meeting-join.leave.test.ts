// J3.48: leaving ends the call through the carrier, once, from wherever the join stands.
import { describe, expect, it } from 'vitest';
import { dialRig, MEETING_ID, SETTLE_SECONDS, settle } from './meeting-rig.js';

describe('joining a meeting by phone: leaving (J3.48)', () => {
  it('leave ends the call', async () => {
    const rig = dialRig();
    const joining = rig.join();
    await settle();
    const relay = await rig.twilio.last().pickUp();
    await rig.elapse(SETTLE_SECONDS * 1000 + 500);
    expect(joining.state.result?.state).toBe('joined');
    await Promise.all([rig.channel.leave(MEETING_ID, 'operator'), rig.channel.leave(MEETING_ID, 'operator')]);
    await rig.channel.leave(MEETING_ID, 'operator');
    expect(rig.twilio.hangUps()).toBe(1);
    expect(relay.isOpen()).toBe(false);
    expect(rig.channel.activeCalls()).toBe(0);
    await rig.stop();
    await settle(10);
    expect(rig.twilio.hangUps()).toBe(1);
    expect(rig.twilio.last().ended).toBe(true);
  });

  it.each(['ringing', 'sending tones', 'at the door', 'waiting'])(
    'an abort while it is %s ends the call',
    async (at) => {
      const rig = dialRig();
      const joining = rig.join();
      await settle();
      const call = rig.twilio.last();
      if (at === 'sending tones') await call.answer();
      if (at === 'at the door' || at === 'waiting') await call.pickUp();
      if (at === 'waiting') await call.bridgeSays('You are in the waiting room.');
      joining.abort.abort();
      await settle(10);
      expect(joining.state.result).toEqual({ state: 'refused', reason: 'not_admitted' });
      expect(rig.twilio.hangUps()).toBe(1);
      await rig.channel.leave(MEETING_ID, 'cancelled');
      await rig.stop();
      expect(rig.twilio.hangUps()).toBe(1);
      expect(call.ended).toBe(true);
      expect(rig.channel.activeCalls()).toBe(0);
    },
  );

  it('an abort while the carrier is still being asked ends the call it then started', async () => {
    const rig = dialRig();
    const release = rig.twilio.holdCreate();
    const joining = rig.join();
    await settle();
    joining.abort.abort();
    await settle(10);
    expect(joining.state.result).toEqual({ state: 'refused', reason: 'not_admitted' });
    expect(rig.twilio.hangUps()).toBe(0);
    // The call counts as open until the carrier was told to end it.
    expect(rig.channel.activeCalls()).toBe(1);
    release();
    await settle(20);
    expect(rig.twilio.hangUps()).toBe(1);
    expect(rig.channel.activeCalls()).toBe(0);
    await rig.stop();
  });

  it('an aborted signal places no call', async () => {
    const rig = dialRig();
    const abort = new AbortController();
    abort.abort();
    expect(await rig.join(undefined, abort).done).toEqual({ state: 'refused', reason: 'not_admitted' });
    expect(rig.twilio.http.requests).toEqual([]);
    await rig.stop();
  });

  it('a carrier that does not end the call does not keep the receptionist', async () => {
    const rig = dialRig({ twilio: { errors: { 'call.update': { status: 500 } } } });
    rig.join();
    await settle();
    await rig.channel.leave(MEETING_ID, 'operator');
    expect(rig.channel.activeCalls()).toBe(0);
    expect(rig.warnings.map((warning) => warning.msg)).toEqual([
      'a call to a meeting could not be ended; its time limit ends it',
    ]);
    await rig.stop();
  });
});
