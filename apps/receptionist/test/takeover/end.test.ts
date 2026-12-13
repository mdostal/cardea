// UI.46: the operator ends a call at once, and ending it again changes nothing.
import { describe, expect, it } from 'vitest';
import { callsLiveEndOperation } from '../../src/operations/ops/calls-live.js';
import { OPERATOR, takeoverRig } from '../support/takeover-rig.js';

describe('end (UI.46)', () => {
  it('operator end is prompt and idempotent', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await call.say('Hello.');
    const input = { slug: 'studio', session_id: call.sessionId };
    const confirm = callsLiveEndOperation.confirm?.describe(input as never);
    expect((await rig.api('calls.live.end', input)).body.error.code).toBe('confirm_required');

    const asked = rig.time.clock.now();
    const began = performance.now();
    const first = await rig.api('calls.live.end', { ...input, confirm });
    // No timer is waited for (the fake clock stands still), and the real time is far under the limit.
    expect(rig.time.clock.now() - asked).toBe(0);
    expect(performance.now() - began).toBeLessThan(500);
    expect(first.body.data).toEqual({ session_id: call.sessionId, ended: true, changed: true });
    const ending = [{ sessionId: call.sessionId, reasonCode: 'operator_ended', speak: rig.config.closingLines.limit }];
    expect(rig.voice.terminated).toEqual(ending);

    // The channel reports the end in its own words; the outcome is the operator's.
    expect(await call.hangUp()).toMatchObject({ kind: 'ended', why: 'operator_ended' });
    expect(rig.ofType('session.ended').map((e) => e.data)).toEqual([
      expect.objectContaining({ why: 'operator_ended', endedBy: 'operator_ended' }),
    ]);

    const before = rig.events.length;
    const second = await rig.api('calls.live.end', { ...input, confirm });
    expect(second.body.data).toEqual({ session_id: call.sessionId, ended: true, changed: false });
    expect(rig.voice.terminated).toEqual(ending);
    expect(rig.events).toHaveLength(before);
    expect(rig.outcomes).toHaveLength(1);
    expect(rig.audit).toEqual([{ sessionId: call.sessionId, action: 'end', by: OPERATOR }]);
  });

  it('waits for no reply in flight', async () => {
    const rig = takeoverRig({ answer: () => new Promise(() => {}) });
    const call = await rig.begin();
    void call.say('Hello.');
    await expect(rig.service.end(call.sessionId, OPERATOR)).resolves.toEqual({ changed: true });
    expect(rig.voice.terminated).toHaveLength(1);
  });
});
