// PANT-3304: the call length still ends a call an operator holds (PANT-3303), so the operator is warned
// in the live view first: one `takeover.time_left` a fixed time before the limit, while they hold it.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { HELD_LENGTH_WARNING_MS } from '../../src/takeover/service.js';
import { OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

const LENGTH = firstNumberLimits.maxDurationMs;
const MINUTE = 60_000;

/** The operator keeps talking, so the idle release never comes, until `until` ms into the call. */
async function talkUntil(rig: ReturnType<typeof takeoverRig>, sessionId: string, from: number, until: number) {
  for (let at = from; at < until; ) {
    const step = Math.min(MINUTE, until - at);
    rig.time.elapse(step);
    at += step;
    await settled();
    if (at < until) await rig.service.say(sessionId, 'Still here.', OPERATOR);
  }
}

describe('warning before a held call reaches its length limit (PANT-3304)', () => {
  it('is published once, a minute before the limit, while the operator holds the call', async () => {
    expect(HELD_LENGTH_WARNING_MS).toBe(MINUTE);
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);

    await talkUntil(rig, call.sessionId, 0, LENGTH - HELD_LENGTH_WARNING_MS - 1);
    expect(rig.ofType('takeover.time_left')).toEqual([]);

    rig.time.elapse(1);
    const warned = rig.ofType('takeover.time_left');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({ sessionId: call.sessionId, data: { msLeft: HELD_LENGTH_WARNING_MS } });
    // It comes after the take, and carries no text.
    const types = rig.events.map((e) => e.type);
    expect(types.indexOf('takeover.time_left')).toBeGreaterThan(types.lastIndexOf('takeover.state'));
    expect(warned[0]?.untrusted ?? {}).toEqual({});

    // Nothing more until the limit ends the call.
    await talkUntil(rig, call.sessionId, LENGTH - HELD_LENGTH_WARNING_MS, LENGTH + 1);
    expect(call.live.tick()).toMatchObject({ verdict: 'end', reason: 'limit_duration' });
    expect(rig.ofType('takeover.time_left')).toHaveLength(1);
  });

  it('a take with less than a minute left warns at once, with what is left', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    rig.time.elapse(LENGTH - 20_000);
    await rig.service.take(call.sessionId, OPERATOR);
    expect(rig.ofType('takeover.time_left').map((e) => e.data)).toEqual([{ msLeft: 20_000 }]);
  });

  it('is not published while the model answers, and not after a release', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    // Held, then handed back before the warning is due.
    await rig.service.take(call.sessionId, OPERATOR);
    rig.time.elapse(MINUTE);
    await rig.service.release(call.sessionId, OPERATOR);
    // The model's call: past the warning time, nothing is published.
    rig.time.elapse(LENGTH - HELD_LENGTH_WARNING_MS);
    await settled();
    expect(rig.ofType('takeover.time_left')).toEqual([]);
    expect(rig.time.armed()).toBe(0);
  });

  it('a second take after a release warns again', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    rig.time.elapse(LENGTH - 30_000);
    await rig.service.take(call.sessionId, OPERATOR);
    await rig.service.release(call.sessionId, OPERATOR);
    rig.time.elapse(10_000);
    await rig.service.take(call.sessionId, OPERATOR);
    expect(rig.ofType('takeover.time_left').map((e) => e.data.msLeft)).toEqual([30_000, 20_000]);
  });

  it('an idle release disarms the warning', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    // Nobody types: the takeover goes back to the model after two minutes, well before the warning.
    rig.time.elapse(2 * MINUTE + 1);
    await settled();
    expect(rig.ofType('takeover.state').map((e) => e.data.action)).toEqual(['take', 'release']);
    rig.time.elapse(LENGTH);
    await settled();
    expect(rig.ofType('takeover.time_left')).toEqual([]);
  });

  it('an operator who ends the call is not warned afterwards', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    await rig.service.end(call.sessionId, OPERATOR);
    expect(rig.time.armed()).toBe(0);
    rig.time.elapse(LENGTH);
    await settled();
    expect(rig.ofType('takeover.time_left')).toEqual([]);
  });
});
