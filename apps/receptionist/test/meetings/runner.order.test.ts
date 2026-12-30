// J3.03: the runner tries joiners in order, down the whole list (PANT-4311; more in runner.ways.test.ts). A person's
// no is final.
import { describe, expect, it } from 'vitest';
import type { JoinRefusal } from '../../src/contracts/index.js';
import { type ScriptedJoinStep, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig } from './rig.js';

function three(first: ScriptedJoinStep) {
  const a = scriptedJoiner({ id: 'channel.meeting-a', steps: [first] });
  const b = scriptedJoiner({ id: 'channel.meeting-b', steps: [{ state: 'failed', reason: 'unreachable' }] });
  const c = scriptedJoiner({ id: 'channel.meeting-c' });
  const rig = meetingRig([
    { id: a.id, joiner: a },
    { id: b.id, joiner: b },
    { id: c.id, joiner: c },
  ]);
  return { a, b, c, rig };
}

describe('meeting runner order (J3.03)', () => {
  it('the next one after a way that did not get in, and none after a person said no', async () => {
    // The first does not get in: the second is tried, and then the third.
    const passing: ScriptedJoinStep[] = [
      { state: 'failed', reason: 'unreachable' },
      { state: 'failed', reason: 'provider_error' },
      { state: 'failed', reason: 'bad_target' },
      { state: 'refused', reason: 'waited_out' },
      { state: 'refused', reason: 'sign_in_required' },
      { state: 'refused', reason: 'number_not_allowed' },
    ];
    for (const step of passing) {
      const { a, b, c, rig } = three(step);
      c.script({ state: 'failed', reason: 'unreachable' });
      const result = await rig.runner.start({
        meetingId: MEETING_ID,
        source: { eventUid: 'evt-1' },
        target: LINK_TARGET,
      }).done;
      expect([a.joinCalls, b.joinCalls, c.joinCalls]).toEqual([1, 1, 1]);
      expect(result).toEqual({ state: 'failed', reason: 'unreachable', joinerId: 'channel.meeting-c' });
      expect(rig.store.latest(MEETING_ID)).toMatchObject({ state: 'failed', reason: 'unreachable' });
    }
    // The fallback joins: the run is in the meeting through the second joiner.
    {
      const { a, b, c, rig } = three({ state: 'failed', reason: 'unreachable' });
      b.script({ state: 'joined' });
      const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-1' }, target: LINK_TARGET });
      await expect.poll(() => rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      expect([a.joinCalls, b.joinCalls, c.joinCalls]).toEqual([1, 1, 0]);
      await run.leave('operator');
    }
    // A person's no: no other joiner is tried, and no leave is called.
    const finals = (['not_admitted', 'locked'] as JoinRefusal[]).map(
      (reason): ScriptedJoinStep => ({ state: 'refused', reason }),
    );
    for (const step of finals) {
      const { a, b, c, rig } = three(step);
      const result = await rig.runner.start({
        meetingId: MEETING_ID,
        source: { eventUid: 'evt-1' },
        target: LINK_TARGET,
      }).done;
      expect([a.joinCalls, b.joinCalls, c.joinCalls]).toEqual([1, 0, 0]);
      expect(result).toMatchObject({ state: 'failed', joinerId: 'channel.meeting-a' });
      expect(rig.fake.begins).toHaveLength(0);
    }
    // A joiner that does not take the target is skipped without a call to `join`.
    {
      const { a, b, c, rig } = three({ state: 'joined' });
      a.accepts = false;
      b.script({ state: 'failed', reason: 'unreachable' });
      const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-1' }, target: LINK_TARGET });
      await expect.poll(() => rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      expect([a.canJoinCalls > 0, a.joinCalls, b.joinCalls, c.joinCalls]).toEqual([true, 0, 1, 1]);
      expect(await run.leave('operator')).toEqual({
        state: 'ended',
        reason: 'operator',
        joinerId: 'channel.meeting-c',
      });
    }
    // No joiner takes the target: the run fails with `bad_target` and nothing is joined.
    {
      const { a, b, c, rig } = three({ state: 'joined' });
      for (const j of [a, b, c]) j.accepts = false;
      const result = await rig.runner.start({
        meetingId: MEETING_ID,
        source: { eventUid: 'evt-1' },
        target: LINK_TARGET,
      }).done;
      expect(result).toEqual({ state: 'failed', reason: 'bad_target' });
      expect(a.joinCalls + b.joinCalls + c.joinCalls).toBe(0);
    }
  });
});
