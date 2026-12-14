// J3.70: what was approved or trusted is the invitation as it was. With another organiser, link or number
// it is another invitation and is decided again.
import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../../src/contracts/calendar.js';
import { invite, OTHER_WAY_IN, STRANGER } from '../support/calendar-double.js';
import { inviteRig, JOINER } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const START = NOON + 30 * MINUTE;
const NUMBER = { kind: 'phone', value: '+16465550142', digits: '0000000000#' } as const;
const OTHER_NUMBER = { ...NUMBER, value: '+16465550143' };
const both = { dial_in: { allowed_countries: ['US'] }, joiners: [{ id: JOINER, settings: {} }] };

describe('a changed invitation (J3.70)', () => {
  it('an approval does not carry over to a changed invitation', async () => {
    const stranger = { organiser: { address: STRANGER }, conference: [NUMBER] };
    const changes: Partial<CalendarEvent>[] = [
      { organiser: { address: 'other@example.net' } },
      { text: { summary: 'Example planning', description: '', location: OTHER_WAY_IN } },
      { conference: [OTHER_NUMBER] },
    ];
    for (const change of changes) {
      const rig = await inviteRig({ meetings: both });
      const event = invite(START, stranger);
      rig.calendar.events = [event];
      await rig.read();
      const id = (await rig.all())[0]?.id as string;
      await rig.store.move(id, 'scheduled', { reason: 'operator' });
      // The same invitation read again, and one with only another title, keep the approval.
      await rig.read();
      rig.calendar.events = [{ ...event, sequence: 1, text: { ...event.text, summary: 'Renamed' } }];
      await rig.read();
      expect(await rig.states(), JSON.stringify(change)).toEqual([['scheduled', 'operator']]);

      rig.events.length = 0;
      rig.calendar.events = [{ ...event, ...change, sequence: 2 }];
      await rig.read();
      expect(await rig.states(), JSON.stringify(change)).toEqual([['held', 'unknown_organiser']]);
      expect(rig.published()).toEqual([['held', 'unknown_organiser']]);
      rig.at(30);
      await rig.look();
      expect(rig.joins).toEqual([]);
    }
  });

  it('a trusted one is held when its organiser is now unknown, and joined by its new link when it is not', async () => {
    const rig = await inviteRig();
    const event = invite(START);
    rig.calendar.events = [event];
    await rig.read();
    const id = (await rig.all())[0]?.id as string;
    rig.calendar.events = [invite(START, { sequence: 1, link: OTHER_WAY_IN })];
    await rig.read();
    expect(await rig.states()).toEqual([['scheduled', 'trusted_organiser']]);
    expect(await rig.store.target(id)).toEqual({ link: OTHER_WAY_IN });
    rig.calendar.events = [invite(START, { sequence: 2, organiser: { address: STRANGER } })];
    await rig.read();
    expect(await rig.states()).toEqual([['held', 'unknown_organiser']]);
    // A link that is not a meeting any more leaves nothing to join.
    rig.calendar.events = [invite(START, { sequence: 3, link: 'https://zoom.us.example.com/j/1' })];
    await rig.read();
    expect(await rig.states()).toEqual([['skipped', 'no_way_in']]);
    expect(rig.published().at(-1)).toEqual(['cancelled', 'no_way_in']);
  });
});
