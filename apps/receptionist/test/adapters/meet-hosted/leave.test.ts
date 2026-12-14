// J3.107: a bot costs money and hears a meeting, so none is left in one.
import { describe, expect, it } from 'vitest';
import { WAIT_POLL_MS } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import { settle } from '../../meetings/rig.js';
import { hostedRig, MEETING } from './rig.js';

describe('leaving (J3.107)', () => {
  it('no bot is left behind', async () => {
    // Asked to leave twice.
    const twice = hostedRig();
    const { media } = await twice.inside();
    await Promise.all([twice.joiner.leave(MEETING, 'operator'), media.close()]);
    await twice.joiner.leave(MEETING, 'operator');
    expect(twice.service.to('POST', '/leave_call/')).toHaveLength(1);
    expect(twice.service.bots.map(({ left }) => left)).toEqual([true]);

    // Stopped while it waits to be let in.
    const waiting = hostedRig();
    waiting.service.next = 'waiting';
    const joining = waiting.join();
    await waiting.pass(WAIT_POLL_MS);
    waiting.abort.abort();
    expect(await joining).toEqual({ state: 'refused', reason: 'not_admitted' });
    await waiting.joiner.leave(MEETING, 'not_admitted');
    expect(waiting.service.to('POST', '/leave_call/')).toHaveLength(1);
    expect(waiting.service.bots[0]?.left).toBe(true);

    // Stopped while the bot is being made: its id is waited for.
    const making = hostedRig();
    const made = making.join();
    making.abort.abort();
    expect((await made).state).toBe('refused');
    await settle(10);
    await making.joiner.leave(MEETING, 'cancelled');
    expect(making.service.bots.every(({ left }) => left)).toBe(true);

    // Cardea stops: every meeting of this joiner.
    const draining = hostedRig();
    await draining.inside();
    await draining.joiner.dispose();
    expect(draining.service.to('POST', '/leave_call/')).toHaveLength(1);
    expect(draining.service.bots[0]?.left).toBe(true);
  });

  it('a bot whose id never arrived is found by the mark of its meeting', async () => {
    const rig = hostedRig();
    rig.service.faults = ['made_but_silent', 401];
    const joining = rig.join();
    await rig.pass(30_000);
    expect(await joining).toEqual({ state: 'failed', reason: 'provider_error' });
    await rig.joiner.leave(MEETING, 'drain');
    expect(rig.service.bots.map(({ left }) => left)).toEqual([true]);
  });

  it('after a crash the bot of the lost meeting is taken out, and no other', async () => {
    const before = hostedRig();
    await before.inside();
    await before.join('meeting-hosted-0002');
    const after = hostedRig({ fetchImpl: before.service.fetch });
    await after.joiner.leave('meeting-hosted-0003', 'operator');
    expect(before.service.to('GET', '0003')).toEqual([]);
    await after.joiner.leave(MEETING, 'lost');
    expect(before.service.bots.map(({ left }) => left)).toEqual([true, false]);
  });

  it('asks again when the service does not answer, a bounded number of times', async () => {
    const rig = hostedRig();
    await rig.inside();
    rig.service.up = false;
    const leaving = rig.joiner.leave(MEETING, 'operator');
    await rig.pass(1_500);
    rig.service.up = true;
    await rig.pass(5_000);
    await leaving;
    expect(rig.service.bots[0]?.left).toBe(true);
    expect(rig.service.to('POST', '/leave_call/').length).toBeLessThanOrEqual(3);
  });
});
