// UI.48: an operator who takes a call and goes quiet does not leave the caller with nobody.
import { describe, expect, it } from 'vitest';
import { OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

describe('auto-release (UI.48)', () => {
  it('idle takeover returns to the model', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    rig.time.elapse(100_000);
    await settled();
    // A line starts the two minutes again.
    await rig.service.say(call.sessionId, 'Still looking.', OPERATOR);
    rig.time.elapse(119_999);
    await settled();
    expect(await call.say('Hello?')).toEqual([]);

    rig.time.elapse(1);
    await settled();
    expect(rig.ofType('takeover.state').at(-1)?.data).toEqual({
      mode: 'model',
      action: 'release',
      operatorSessionId: 'system',
    });
    expect(rig.audit.at(-1)).toEqual({ sessionId: call.sessionId, action: 'release' });
    expect(await call.say('Are you there?')).toEqual(['How can I help?']);
    expect(rig.time.armed()).toBe(0);
  });

  it('a release or the end of the call stops the clock', async () => {
    const rig = takeoverRig();
    const released = await rig.begin();
    await rig.service.take(released.sessionId, OPERATOR);
    await rig.service.release(released.sessionId, OPERATOR);
    const hungUp = await rig.begin();
    await rig.service.take(hungUp.sessionId, OPERATOR);
    await hungUp.hangUp();
    expect(rig.time.armed()).toBe(0);
  });
});
