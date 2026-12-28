// J3.47: what the carrier reports becomes one reason of the table, with none of the carrier's text.
import { describe, expect, it } from 'vitest';
import { SENTINEL_SID, SENTINEL_TOKEN } from '../support/fake-twilio-http.js';
import { type DialRigOptions, dialRig, settle, TARGET } from './meeting-rig.js';

const unreachable = { state: 'failed', reason: 'unreachable' };

async function placed(opts: DialRigOptions = {}) {
  const rig = dialRig(opts);
  const joining = rig.join();
  await settle();
  return { rig, joining };
}

describe('joining a meeting by phone: failures (J3.47)', () => {
  it('failures map to the enum', async () => {
    // Busy, no answer, rejected: nobody took the call, and there is nothing to hang up.
    for (const status of ['busy', 'no-answer', 'failed', 'canceled']) {
      const { rig, joining } = await placed();
      expect((await rig.twilio.last().status(status)).status).toBe(204);
      expect(joining.state.result, status).toEqual(unreachable);
      expect(rig.twilio.hangUps(), status).toBe(0);
      expect(rig.channel.activeCalls()).toBe(0);
      await rig.stop();
    }

    // The carrier does not start the call.
    const refused = await placed({ twilio: { errors: { 'call.create': { status: 401, code: 20003 } } } });
    await settle(10);
    expect(refused.joining.state.result).toEqual({ state: 'failed', reason: 'provider_error' });
    const traces = refused.rig.traces();
    expect(refused.rig.warnings).toHaveLength(1);
    for (const secret of [SENTINEL_SID, SENTINEL_TOKEN, 'requested resource', '/2010-04-01/']) {
      expect(traces).not.toContain(secret);
    }
    await refused.rig.stop();

    // The bridge hangs up before it let the receptionist in.
    const dropped = await placed();
    await dropped.rig.twilio.last().pickUp();
    await dropped.rig.elapse(3_000);
    await dropped.rig.twilio.last().over();
    expect(dropped.joining.state.result).toEqual(unreachable);
    await dropped.rig.stop();

    // No stored account: not offered, and nothing is asked of the carrier.
    const without = dialRig({ meetings: { account: null } });
    expect(without.channel.canJoin(TARGET)).toBe(false);
    expect(await without.join().done).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(without.twilio.http.requests).toEqual([]);
    await without.stop();
  });

  it('a call nobody reports on is ended and counts as unreachable', async () => {
    const silent = await placed();
    await silent.rig.elapse(60_000);
    expect(silent.joining.state.result).toEqual(unreachable);
    expect(silent.rig.twilio.hangUps()).toBe(1);
    await silent.rig.stop();

    // Answered, and the relay never opens.
    const stuck = await placed();
    await stuck.rig.twilio.last().answer();
    await stuck.rig.elapse(20_000);
    expect(stuck.joining.state.settled).toBe(0);
    await stuck.rig.elapse(60_000);
    expect(stuck.joining.state.result).toEqual(unreachable);
    expect(stuck.rig.twilio.hangUps()).toBe(1);
    await stuck.rig.stop();
  });

  it('the carrier may ask before its answer to the creating request was read', async () => {
    const rig = dialRig();
    const release = rig.twilio.holdCreate();
    const joining = rig.join();
    await settle();
    await rig.twilio.last().pickUp();
    release();
    await rig.elapse(10_000);
    expect(joining.state.result?.state).toBe('joined');
    await rig.stop();
    expect(rig.twilio.hangUps(rig.twilio.last().sid)).toBe(1);
  });

  it('an install without a public address or a route places no call', async () => {
    const rig = dialRig({ meetings: { routeId: async () => undefined } });
    expect(await rig.join().done).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(rig.twilio.http.requests).toEqual([]);
    await rig.stop();
  });
});
