// PANT-4311: one meeting has several ways in, and they are tried in order, down the whole list, never two at once.
// A person's no ends all of them. Scripted joiners and the injected clock only.
import { describe, expect, it } from 'vitest';
import type { JoinFailure, JoinRefusal } from '../../src/contracts/index.js';
import type { MeetingRunnerDeps, WayTried } from '../../src/meetings/runner.js';
import { type ScriptedJoiner, type ScriptedJoinStep, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

const ID = (n: number) => `channel.meeting-${'abcd'[n]}`;
const JOINED: ScriptedJoinStep = { state: 'joined' };

function ways(steps: ScriptedJoinStep[][], more: Partial<MeetingRunnerDeps> = {}, minutes?: number) {
  const joiners = steps.map((own, n) => scriptedJoiner({ id: ID(n), steps: own }));
  const tried: WayTried[] = [];
  const rig = meetingRig(
    joiners.map((joiner) => ({ id: joiner.id, joiner })),
    { onWay: (one) => void tried.push(one), ...more },
  );
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-ways' },
    target: LINK_TARGET,
    ...(minutes === undefined ? {} : { scheduledEnd: rig.clock.now() + minutes * 60_000 }),
  });
  const states = () => rig.events.map((e) => e.data.state);
  const inside = (n: number) => expect.poll(() => states().filter((s) => s === 'in_meeting').length).toBe(n);
  const media = (joiner: ScriptedJoiner, i = 0) => joiner.media[i] as (typeof joiner.media)[number];
  return { joiners, joins: () => joiners.map((j) => j.joinCalls), rig, run, tried, states, inside, media };
}

describe('the ways into a meeting (PANT-4311)', () => {
  it('a way that breaks before the meeting: the next one is tried, down the whole list', async () => {
    const broken: JoinFailure[] = ['unreachable', 'bad_target', 'provider_error'];
    const t = ways([...broken.map((reason): ScriptedJoinStep[] => [{ state: 'failed', reason }]), [JOINED]]);
    await t.inside(1);
    expect(t.joins()).toEqual([1, 1, 1, 1]);
    expect(t.tried).toEqual([
      ...broken.map((came, n) => ({ joinerId: ID(n), came })),
      { joinerId: ID(3), came: 'joined' },
    ]);
    // Each was told to go before the next one started.
    for (const joiner of t.joiners.slice(0, 3)) expect(joiner.effectiveLeaves).toBe(1);
    await t.run.leave('operator');
    // None gets in: the last one's reason is the meeting's.
    const none = ways([[{ state: 'failed', reason: 'unreachable' }], [{ state: 'failed', reason: 'no_line_free' }]]);
    expect(await none.run.done).toEqual({ state: 'failed', reason: 'no_line_free', joinerId: ID(1) });
  });

  it('a way that cannot say it is out ends the list', async () => {
    const t = ways([[{ state: 'failed', reason: 'provider_error' }], [JOINED]]);
    (t.joiners[0] as ScriptedJoiner).leave = () => Promise.reject(new Error('still there'));
    expect(await t.run.done).toMatchObject({ state: 'failed', reason: 'provider_error' });
    expect(t.joins()).toEqual([1, 0]);
  });

  it('a drop in the middle: the same way as often as it allows, then the next; one meeting', async () => {
    const t = ways([[JOINED, JOINED], [JOINED]]);
    await t.inside(1);
    t.media(t.joiners[0] as ScriptedJoiner).signal('lost');
    await t.inside(2);
    expect(t.joins()).toEqual([2, 0]);
    t.media(t.joiners[0] as ScriptedJoiner, 1).signal('lost');
    await t.inside(3);
    expect(t.joins()).toEqual([2, 1]);
    // Always the one meeting, walked into again: `joining` with `lost` is what marks the gap.
    expect(t.rig.store.rows.map((row) => [row.meetingId, row.state, row.reason])).toEqual(
      [
        ['joining', undefined],
        ['in_meeting', undefined],
        ['joining', 'lost'],
        ['in_meeting', undefined],
        ['joining', 'lost'],
        ['in_meeting', undefined],
      ].map((row) => [MEETING_ID, ...row]),
    );
    await t.run.leave('operator');

    // It does not get back in by the first way, whatever the reason but a person's: the next.
    const back = ways([[JOINED, { state: 'refused', reason: 'sign_in_required' }], [JOINED]]);
    await back.inside(1);
    back.media(back.joiners[0] as ScriptedJoiner).signal('lost');
    await back.inside(2);
    expect(back.joins()).toEqual([2, 1]);
    await back.run.leave('operator');
  });

  it('the meeting is over: that is no drop, and nothing goes in again', async () => {
    const t = ways([[JOINED], [JOINED]]);
    await t.inside(1);
    t.media(t.joiners[0] as ScriptedJoiner).signal('ended');
    expect(await t.run.done).toMatchObject({ state: 'ended', reason: 'ended' });
    expect(t.joins()).toEqual([1, 0]);
    // The connection goes after the planned end, and nobody was heard lately: the next way is not tried.
    const late = ways([[JOINED, { state: 'failed', reason: 'unreachable' }], [JOINED]], {}, 1);
    await late.inside(1);
    late.rig.clock.elapse(2 * 60_000);
    late.media(late.joiners[0] as ScriptedJoiner).signal('lost');
    expect(await late.run.done).toMatchObject({ state: 'ended', reason: 'lost' });
    expect(late.joins()).toEqual([2, 0]);
  });

  it('the wait at the door ran out, or its sign-in is gone: the next way is tried', async () => {
    const t = ways([[{ state: 'hold' }], [{ state: 'refused', reason: 'waited_out' }], [JOINED]], {
      admitWaitSeconds: 60,
    });
    await expect.poll(() => t.states()).toContain('waiting');
    t.rig.clock.elapse(60_000);
    await t.inside(1);
    expect(t.tried.map((one) => one.came)).toEqual(['waiting', 'waited_out', 'waited_out', 'joined']);
    await t.run.leave('operator');
    const signedOut = ways([[{ state: 'refused', reason: 'sign_in_required' }], [JOINED]]);
    await signedOut.inside(1);
    expect(signedOut.tried[0]).toEqual({ joinerId: ID(0), came: 'sign_in_required' });
    await signedOut.run.leave('operator');
  });

  it("a person's no ends every way: kept out, locked, removed or asked to leave", async () => {
    for (const reason of ['not_admitted', 'locked'] as JoinRefusal[]) {
      const t = ways([[{ state: 'refused', reason }], [JOINED]]);
      expect(await t.run.done).toEqual({ state: 'failed', reason, joinerId: ID(0) });
      expect(t.joins()).toEqual([1, 0]);
      // Also while it goes back in after a drop, and in the middle of the ways after it.
      const again = ways([[JOINED, { state: 'refused', reason }], [JOINED]]);
      await again.inside(1);
      again.media(again.joiners[0] as ScriptedJoiner).signal('lost');
      expect(await again.run.done).toMatchObject({ state: 'ended', reason: 'not_admitted' });
      expect(again.joins()).toEqual([2, 0]);
    }
    const removed = ways([[JOINED], [JOINED]]);
    await removed.inside(1);
    removed.media(removed.joiners[0] as ScriptedJoiner).signal('removed');
    expect(await removed.run.done).toMatchObject({ state: 'ended', reason: 'removed' });
    expect(removed.joins()).toEqual([1, 0]);
  });

  it('a way that only listens is passed over unless it takes notes', async () => {
    for (const onlyNotes of [false, true]) {
      const feed = scriptedJoiner({ id: ID(0), abilities: { listens_only: true } });
      const next = scriptedJoiner({ id: ID(1) });
      const tried: WayTried[] = [];
      const rig = meetingRig(
        [feed, next].map((joiner) => ({ id: joiner.id, joiner })),
        {
          onWay: (one) => void tried.push(one),
          onlyNotes: () => onlyNotes,
        },
      );
      const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'e' }, target: LINK_TARGET });
      await expect.poll(() => rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      expect([feed.joinCalls, next.joinCalls]).toEqual(onlyNotes ? [1, 0] : [0, 1]);
      expect(tried[0]?.came).toBe(onlyNotes ? 'joined' : 'only_listens');
      await run.leave('operator');
    }
  });

  it('asks before every way that starts: nothing goes in after an objection or beside another live way', async () => {
    for (const [answer, reason] of [
      ['taken', 'already_there'],
      ['no', 'not_admitted'],
      ['kept_out', 'kept_out'],
    ] as const) {
      const t = ways([[JOINED], [JOINED]], { mayEnter: async () => answer });
      expect(await t.run.done).toMatchObject({ state: 'failed', reason });
      expect(t.joins()).toEqual([0, 0]);
    }
    let free: 'yes' | 'no' = 'yes';
    const t = ways([[JOINED], [JOINED]], { mayEnter: async () => free });
    await t.inside(1);
    free = 'no';
    t.media(t.joiners[0] as ScriptedJoiner).signal('lost');
    expect(await t.run.done).toMatchObject({ state: 'ended', reason: 'lost' });
    await settle();
    expect(t.joins()).toEqual([1, 0]);
  });

  it('whether it may go in cannot be found out: asked again for a while, then a reason of its own', async () => {
    for (const mends of [true, false]) {
      let asked = 0;
      const t = ways([[JOINED]], {
        mayEnter: async () => {
          asked += 1;
          if (mends && asked === 3) return 'yes';
          if (asked === 1) return 'unsure';
          throw new Error('database is locked');
        },
      });
      for (let i = 0; i < 8; i += 1) {
        await settle();
        t.rig.clock.elapse(10_000);
      }
      if (mends) {
        await t.inside(1);
        await t.run.leave('operator');
      } else {
        expect(await t.run.done).toEqual({ state: 'failed', reason: 'not_checked', joinerId: ID(0) });
        expect(t.joins()).toEqual([0]);
      }
    }
    // Stopped while it waits, it is just stopped.
    const t = ways([[JOINED]], { mayEnter: async () => 'unsure' });
    await settle();
    expect(await t.run.leave('drain')).toMatchObject({ state: 'ended', reason: 'drain' });
    expect(t.joins()).toEqual([0]);
  });

  it('another Cardea took the meeting over: it goes without a word, and not back in', async () => {
    const t = ways([[JOINED, JOINED], [JOINED]]);
    await t.inside(1);
    const media = t.media(t.joiners[0] as ScriptedJoiner);
    await expect.poll(() => media.spoken.length).toBeGreaterThan(0);
    const said = media.spoken.length;
    expect(await t.run.leave('lost')).toMatchObject({ state: 'ended', reason: 'lost' });
    expect(media.spoken).toHaveLength(said);
    expect(t.joiners[0]?.effectiveLeaves).toBe(1);
    expect(t.joins()).toEqual([1, 0]);
  });
});
