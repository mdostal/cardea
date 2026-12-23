// PANT-3303: the silence and turn limits are the model's. A call an operator holds does not hear the
// limit line for either; the call length still applies, and silence counts again from the release.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

const SILENCE = firstNumberLimits.maxSilenceMs;

describe('limits while an operator holds the call (PANT-3303)', () => {
  it('silence and turns past their limits end nothing while the operator holds the call', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);

    // Well past the silence limit, the operator still looking something up.
    rig.time.elapse(SILENCE * 4);
    await settled();
    expect(call.live.tick()).toBeUndefined();
    await rig.service.say(call.sessionId, 'One moment, please.', OPERATOR);

    // More caller lines than the turn limit allows.
    for (let i = 0; i <= firstNumberLimits.maxTurns; i += 1) expect(await call.say(`Line ${i}.`)).toEqual([]);
    rig.time.elapse(SILENCE + 1);
    await settled();
    expect(call.live.tick()).toBeUndefined();

    expect(call.live.outcome()).toBeUndefined();
    expect(rig.voice.terminated).toEqual([]);
    expect(rig.voice.spoken.map((s) => s.text)).toEqual(['One moment, please.']);
  });

  it('back with the model, silence counts from the release', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    rig.time.elapse(SILENCE * 2);
    await rig.service.release(call.sessionId, OPERATOR);

    rig.time.elapse(SILENCE - 1);
    expect(call.live.tick()).toBeUndefined();
    rig.time.elapse(2);
    expect(call.live.tick()).toMatchObject({ verdict: 'end', reason: 'limit_silence' });
  });

  it('the call length still ends a held call', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    // The operator keeps talking, so the idle release never comes.
    for (let spent = 0; spent <= firstNumberLimits.maxDurationMs; spent += 60_000) {
      expect(call.live.tick()).toBeUndefined();
      await rig.service.say(call.sessionId, 'Still here.', OPERATOR);
      rig.time.elapse(60_000);
      await settled();
    }
    expect(call.live.tick()).toMatchObject({ verdict: 'end', reason: 'limit_duration' });
  });
});
