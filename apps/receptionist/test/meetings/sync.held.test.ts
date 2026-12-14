// J3.68: an invitation from somebody the operator has not listed waits, and only the operator releases it.
import { describe, expect, it } from 'vitest';
import { invite, STRANGER } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const START = NOON + 30 * MINUTE;
const fromStranger = () => invite(START, { organiser: { address: STRANGER } });

describe('unknown organisers (J3.68)', () => {
  it('unknown organisers wait for the operator', async () => {
    const rig = await inviteRig();
    rig.calendar.events = [fromStranger()];
    expect(await rig.read()).toMatchObject({ ok: true, counts: { held: 1 }, changed: 1 });
    expect(await rig.states()).toEqual([['held', 'unknown_organiser']]);
    expect(rig.published()).toEqual([['held', 'unknown_organiser']]);
    // Read again, it is the same meeting: no second event, and it does not release itself.
    await rig.read();
    expect(rig.events).toHaveLength(1);

    // Approved before its start, it is joined.
    const [held] = await rig.all();
    await rig.store.move(held?.id as string, 'scheduled', { reason: 'operator' });
    await rig.read();
    expect(await rig.states()).toEqual([['scheduled', 'operator']]);
    rig.at(29);
    await rig.look();
    expect(rig.joins).toHaveLength(0);
    rig.at(29.5);
    await rig.look();
    expect(rig.joins.map(({ id }) => id)).toEqual([held?.id]);
    expect(rig.calendar.reads.length).toBeGreaterThan(2);
    expect(Object.keys(rig.calendar.reader)).toEqual(['list']);
  });

  it('one that nobody approved is missed at its start', async () => {
    const rig = await inviteRig();
    rig.calendar.events = [fromStranger()];
    await rig.read();
    rig.at(29.9);
    await rig.look();
    expect(await rig.states()).toEqual([['held', 'unknown_organiser']]);
    rig.at(30);
    await rig.look();
    await rig.look();
    expect(await rig.states()).toEqual([['missed', 'unknown_organiser']]);
    expect(rig.published()).toEqual([
      ['held', 'unknown_organiser'],
      ['missed', 'unknown_organiser'],
    ]);
    await rig.read();
    expect(await rig.states()).toEqual([['missed', 'unknown_organiser']]);
    expect(rig.joins).toEqual([]);
  });

  it('what is not invited yet counts as soon as the operator trusts it', async () => {
    const rig = await inviteRig();
    rig.calendar.events = [fromStranger()];
    await rig.read();
    rig.set({ trusted_organisers: [STRANGER] });
    await rig.read();
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);
    // And stops counting when the trust is taken back.
    rig.set({ trusted_organisers: [] });
    await rig.read();
    expect(await rig.states()).toEqual([['held', 'unknown_organiser']]);
  });
});
