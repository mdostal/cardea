// PANT-2764: kick recovery for Cardea's own joiners. A removal is the host's decision and is never
// rejoined; a dropped connection (`lost`) is rejoined once, with the same joiner, within
// `rejoin_seconds`, and every removal and rejoin is published on the event stream with its reason.
// Fakes only: a scripted joiner and the injected clock.
import { describe, expect, it } from 'vitest';
import { MEETING_STATE_SCHEMAS } from '../../src/events/types.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { LINK_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

const JOINER = 'channel.meeting-a';

function start(
  steps: NonNullable<Parameters<typeof scriptedJoiner>[0]>['steps'],
  rejoinSeconds?: number,
  minutes?: number,
) {
  const joiner = scriptedJoiner({ id: JOINER, steps });
  // It cannot take this meeting; what happens where it can is in runner.ways.test.ts.
  const second = scriptedJoiner({ id: 'channel.meeting-b' });
  second.accepts = false;
  const rig = meetingRig(
    [
      { id: joiner.id, joiner },
      { id: second.id, joiner: second },
    ],
    rejoinSeconds === undefined ? {} : { rejoinSeconds },
  );
  const run = rig.runner.start({
    meetingId: MEETING_ID,
    source: { eventUid: 'evt-rejoin' },
    target: LINK_TARGET,
    ...(minutes === undefined ? {} : { scheduledEnd: rig.clock.now() + minutes * 60_000 }),
  });
  const media = (i: number) => joiner.media[i] as ScriptedTextMedia;
  const states = () => rig.events.map((e) => e.data.state);
  const stored = () => rig.store.rows.map((row) => [row.state, row.reason]);
  return { joiner, second, rig, run, media, states, stored };
}

describe('kick recovery (PANT-2764)', () => {
  it('a removal never rejoins: one join, `left` with `removed`, the meeting ended `removed`', async () => {
    const t = start([{ state: 'joined' }]);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('removed');
    expect(await t.run.done).toEqual({ state: 'ended', reason: 'removed', joinerId: JOINER });
    await settle();
    expect(t.joiner.joinCalls).toBe(1);
    expect(t.second.joinCalls).toBe(0);
    expect(t.states()).toEqual(['joining', 'in_meeting', 'left']);
    expect(t.states()).not.toContain('rejoining');
    expect(t.rig.events.at(-1)?.data).toEqual({ state: 'left', joinerId: JOINER, reason: 'removed' });
    expect(t.rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'removed' });
    expect(t.joiner.leaveCalls).toEqual([{ meetingId: MEETING_ID, reason: 'removed' }]);
  });

  it('a drop rejoins once with the same joiner, and a second drop ends the meeting `lost`', async () => {
    const t = start([{ state: 'joined' }, { state: 'joined' }, { state: 'joined' }]);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    await expect.poll(() => t.states().filter((s) => s === 'in_meeting')).toHaveLength(2);
    expect(t.joiner.joinCalls).toBe(2);
    expect(t.second.joinCalls).toBe(0);
    // The rejoin is published with its reason, and the meeting was stored joining again with it.
    expect(t.states()).toEqual(['joining', 'in_meeting', 'rejoining', 'in_meeting']);
    expect(t.rig.events[2]?.data).toEqual({ state: 'rejoining', joinerId: JOINER, reason: 'lost' });
    expect(t.stored()).toEqual([
      ['joining', undefined],
      ['in_meeting', undefined],
      ['joining', 'lost'],
      ['in_meeting', undefined],
    ]);
    // The dropped media was closed, the joiner told, and a new conversation began on the new media.
    expect(t.media(0).closes).toBeGreaterThan(0);
    expect(t.joiner.leaveCalls[0]).toEqual({ meetingId: MEETING_ID, reason: 'lost' });
    expect(t.rig.fake.begins).toHaveLength(2);
    for (const event of t.rig.events) expect(MEETING_STATE_SCHEMAS.data.safeParse(event.data).success).toBe(true);

    // The one rejoin is used: a second drop ends it.
    t.media(1).signal('lost');
    expect(await t.run.done).toEqual({ state: 'ended', reason: 'lost', joinerId: JOINER });
    expect(t.joiner.joinCalls).toBe(2);
    expect(t.states()).toEqual(['joining', 'in_meeting', 'rejoining', 'in_meeting', 'left']);
    expect(t.rig.events.at(-1)?.data).toEqual({ state: 'left', joinerId: JOINER, reason: 'lost' });
    expect(t.rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'lost' });
  });

  it('a drop after the planned end is rejoined too: this way in sees who is there', async () => {
    const t = start([{ state: 'joined' }, { state: 'joined' }], undefined, 1);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.rig.clock.elapse(2 * 60_000);
    t.media(0).signal('lost');
    await expect.poll(() => t.states().filter((s) => s === 'in_meeting')).toHaveLength(2);
    expect(t.joiner.joinCalls).toBe(2);
    await t.run.leave('operator');
  });

  it('a rejoin that is not let in within `rejoin_seconds` ends `lost`, with no timer left', async () => {
    const t = start([{ state: 'joined' }, { state: 'hold' }], 20);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    await expect.poll(() => t.states()).toContain('rejoining');
    await settle();
    t.rig.clock.elapse(19_000);
    await settle();
    expect(t.states().at(-1)).not.toBe('left');
    t.rig.clock.elapse(1_000);
    expect(await t.run.done).toEqual({ state: 'ended', reason: 'lost', joinerId: JOINER });
    expect(t.joiner.joinCalls).toBe(2);
    expect(t.second.joinCalls).toBe(0);
    expect(t.rig.events.at(-1)?.data).toEqual({ state: 'left', joinerId: JOINER, reason: 'lost' });
    expect(t.rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'lost' });
    expect(t.rig.clock.pending()).toBe(0);
  });

  it('a rejoin refused at the door ends `not_admitted`', async () => {
    const t = start([{ state: 'joined' }, { state: 'refused', reason: 'not_admitted' }]);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    expect(await t.run.done).toEqual({ state: 'ended', reason: 'not_admitted', joinerId: JOINER });
    expect(t.joiner.joinCalls).toBe(2);
    expect(t.rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'not_admitted' });
  });

  it('`rejoin_seconds` 0 never rejoins', async () => {
    const t = start([{ state: 'joined' }, { state: 'joined' }], 0);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    expect(await t.run.done).toEqual({ state: 'ended', reason: 'lost', joinerId: JOINER });
    expect(t.joiner.joinCalls).toBe(1);
    expect(t.states()).toEqual(['joining', 'in_meeting', 'left']);
  });

  it("the operator's stop during the rejoin joins nothing more", async () => {
    const t = start([{ state: 'joined' }, { state: 'hold' }], 30);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    await expect.poll(() => t.states()).toContain('rejoining');
    await settle();
    const left = await t.run.leave('operator');
    expect(left).toEqual({ state: 'ended', reason: 'cancelled', joinerId: JOINER });
    expect(await t.run.done).toEqual(left);
    expect(t.joiner.joinCalls).toBe(2);
    expect(t.rig.events.at(-1)?.data).toEqual({ state: 'left', joinerId: JOINER, reason: 'cancelled' });
    expect(t.rig.clock.pending()).toBe(0);
  });

  it('the operator ends a rejoined meeting as before', async () => {
    const t = start([{ state: 'joined' }, { state: 'joined' }]);
    await expect.poll(() => t.states()).toContain('in_meeting');
    t.media(0).signal('lost');
    await expect.poll(() => t.states().filter((s) => s === 'in_meeting')).toHaveLength(2);
    expect(await t.run.leave('operator')).toEqual({ state: 'ended', reason: 'operator', joinerId: JOINER });
    expect(t.rig.store.latest(MEETING_ID)).toMatchObject({ state: 'ended', reason: 'operator' });
  });
});
