// J3.71: one meeting is joined once, whoever looks at it and however often.
import { describe, expect, it } from 'vitest';
import { invite } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const START = NOON + 30 * MINUTE;

describe('one join (J3.71)', () => {
  it('never joins twice', async () => {
    const rig = await inviteRig();
    const other = await inviteRig({ db: await rig.again(), calendar: rig.calendar });
    rig.calendar.events = [invite(START), invite(START)];
    await Promise.all([rig.read(), other.read()]);
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);

    for (const one of [rig, other]) one.at(29.5);
    await Promise.all([rig.look(), other.look(), rig.look(), other.look()]);
    expect(rig.joins.length + other.joins.length).toBe(1);
    await rig.read();
    for (const one of [rig, other]) one.at(31);
    await Promise.all([rig.look(), other.look()]);
    expect(rig.joins.length + other.joins.length).toBe(1);
    expect(await rig.states()).toEqual([['joining', null]]);
  });

  it('one meeting at a time: the next waits for the one before it, as long as it may be late', async () => {
    const rig = await inviteRig({ meetings: { join_before_seconds: 0, late_join_minutes: 5 } });
    const next = (n: number) => invite(START + n * 30 * MINUTE, { uid: `event-${n}@example.com` });
    rig.calendar.events = [next(0), next(1), next(2)];
    await rig.read();
    rig.at(30);
    await rig.look();
    const first = rig.joins[0]?.id as string;
    await rig.store.move(first, 'in_meeting', { joinerId: 'channel.test-meet' });
    // It runs over into the second one.
    rig.at(62);
    await rig.look();
    expect(rig.joins).toHaveLength(1);
    await rig.store.move(first, 'ended', { reason: 'outcome' });
    rig.at(63);
    await rig.look();
    expect(rig.joins).toHaveLength(2);
    // That one runs on past the last moment of the third.
    rig.at(96);
    await rig.look();
    expect((await rig.states()).at(-1)).toEqual(['missed', 'too_late']);
  });
});
