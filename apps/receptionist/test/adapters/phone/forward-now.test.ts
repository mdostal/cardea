// ui-takeover-ops: the operator puts a phone call through. The dial goes to the configured target's
// number, looked up by its id as for a forward of the receptionist's own, and whatever the dial gives
// is recorded as the operator's.
import { describe, expect, it } from 'vitest';
import { FICTIONAL_E164 } from '../../screening/fixtures.js';
import { phoneRig } from './helpers.js';

const CLOSING = { speak: 'I will put you through.' };

async function talking() {
  const rig = phoneRig();
  const call = await rig.carrier.call();
  const relay = await call.connect();
  const forwardNow = (targetId: string, sessionId = 'phone-0001') =>
    rig.channel.forwardNow?.(sessionId, targetId, CLOSING) as Promise<void>;
  return { rig, call, relay, forwardNow };
}

describe('phone channel: forward now', () => {
  it('dials the configured number with no model outcome', async () => {
    const { rig, call, relay, forwardNow } = await talking();
    await forwardNow('studio-desk');
    expect(relay.spoken().at(-1)).toBe(CLOSING.speak);
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'studio-desk' });
    expect(JSON.stringify(relay.sent)).not.toContain(FICTIONAL_E164.slice(1));

    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FICTIONAL_E164);
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    expect(rig.outcomes.map((entry) => entry.outcome)).toEqual([
      { kind: 'forwarded', targetId: 'studio-desk', mode: 'cold', reached: 'yes', by: 'operator' },
    ]);
    await call.bridgedCallEnds();
    await rig.stop();
  });

  it('refuses a target nobody configured and a session it does not have, and the call goes on', async () => {
    const { rig, relay, forwardNow } = await talking();
    for (const id of ['premium-desk', FICTIONAL_E164]) {
      await expect(forwardNow(id)).rejects.toMatchObject({ kind: 'unknown_target' });
    }
    await expect(forwardNow('studio-desk', 'phone-9999')).rejects.toMatchObject({ kind: 'no_call' });
    expect(relay.isOpen()).toBe(true);
    expect(relay.handoff()).toBeUndefined();
    await rig.stop();
  });

  it('posted handoff data for another target is not followed', async () => {
    const { rig, call, forwardNow } = await talking();
    await forwardNow('studio-desk');
    await call.sessionEnded({ HandoffData: JSON.stringify({ v: 1, kind: 'forward', targetId: 'premium-desk' }) });
    expect(call.dial).toBeUndefined();
    await rig.stop();
  });
});
