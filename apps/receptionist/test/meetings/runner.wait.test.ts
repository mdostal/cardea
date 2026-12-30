// J3.04: the wait to be let in is bounded by `admit_wait_seconds` on the injected clock.
import { describe, expect, it } from 'vitest';
import { scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

describe('meeting runner wait (J3.04)', () => {
  it('the wait to be let in is bounded', async () => {
    const joiner = scriptedJoiner({ id: 'channel.meeting-a', steps: [{ state: 'hold' }] });
    const second = scriptedJoiner({ id: 'channel.meeting-b' });
    second.accepts = false;
    const rig = meetingRig(
      [
        { id: joiner.id, joiner },
        { id: second.id, joiner: second },
      ],
      { admitWaitSeconds: 120 },
    );
    const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-1' }, target: LINK_TARGET });
    let settled = false;
    void run.done.then(() => {
      settled = true;
    });
    await settle();
    // Waiting is reported once, and the run keeps waiting until the bound.
    expect(rig.events.map((e) => e.data.state)).toEqual(['joining', 'waiting']);
    rig.clock.elapse(119_000);
    await settle();
    expect(settled).toBe(false);
    rig.clock.elapse(1_000);
    const result = await run.done;
    expect(result).toEqual({ state: 'ended', reason: 'waited_out', joinerId: 'channel.meeting-a' });
    // The join was aborted, `leave` was called once with `waited_out`, and the reason was recorded.
    expect(joiner.leaveCalls).toEqual([{ meetingId: MEETING_ID, reason: 'waited_out' }]);
    expect(rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'waited_out' });
    expect(rig.events.at(-1)?.data).toEqual({ state: 'left', joinerId: 'channel.meeting-a', reason: 'waited_out' });
    // `begin` was never called, no joiner that cannot take the meeting was tried and no timer is left.
    expect(rig.fake.begins).toHaveLength(0);
    expect(second.joinCalls).toBe(0);
    expect(rig.clock.pending()).toBe(0);
    // A later leave on the run does nothing more.
    await run.leave('operator');
    expect(joiner.leaveCalls).toHaveLength(1);

    // A join that never settles, even on abort, is let go of all the same.
    const stuck = scriptedJoiner({ id: 'channel.meeting-stuck' });
    stuck.join = () => new Promise(() => {});
    const rig2 = meetingRig([{ id: stuck.id, joiner: stuck }], { admitWaitSeconds: 60 });
    const run2 = rig2.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'evt-2' }, target: LINK_TARGET });
    await settle();
    rig2.clock.elapse(60_000);
    expect(await run2.done).toMatchObject({ state: 'ended', reason: 'waited_out' });
    expect(stuck.leaveCalls).toHaveLength(1);
    expect(rig2.fake.begins).toHaveLength(0);
  });
});
