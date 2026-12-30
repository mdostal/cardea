// PANT-3220 (S14-03, T4): a meeting the receptionist booked itself is joined, whatever `meetings.select`
// says. The private mark counts only for an event this receptionist's own booking store holds; every
// other event still goes through `select` and is dropped unread. The policy, the limits (D50) and the
// operator's dismissals apply to a booked meeting as to any other.
import { describe, expect, it } from 'vitest';
import { selectInvitations } from '../../src/calendar/select.js';
import type { CalendarEvent } from '../../src/contracts/calendar.js';
import { DESK, invite } from '../support/calendar-double.js';
import { inviteRig } from './invite-rig.js';
import { MINUTE, NOON } from './store-rig.js';

const SLUG = 'studio';
const START = NOON + 30 * MINUTE;
const GUEST = 'guest@example.com';

/** An event this receptionist booked: only its guest is invited, and it carries the mark. */
const booked = (n: number, mark: Partial<NonNullable<CalendarEvent['booked']>> = {}, start = START) =>
  invite(start + n * 60 * MINUTE, {
    uid: `booked${n}@calendar.example.com`,
    attendees: [{ address: GUEST }],
    booked: { receptionist: SLUG, event: `booked${n}`, booking: `bk_${n}`, ...mark },
  });

/** Another event on the calendar, inviting nobody this receptionist is. */
const other = (n: number) =>
  invite(START + n * 60 * MINUTE, {
    uid: `private-${n}@example.com`,
    attendees: [{ address: GUEST }],
    text: { summary: `MARKER-PRIVATE-${n}`, description: '', location: '' },
  });

describe('selectInvitations keeps what was booked here (PANT-3220)', () => {
  const events = [
    booked(1),
    // A mark nobody's booking store holds: anyone with access to the calendar could write it.
    booked(2, { event: 'forged-0002' }),
    // Booked by another receptionist of the same account.
    booked(3, { receptionist: 'second-desk' }),
    other(4),
    invite(START + 5 * 60 * MINUTE, { uid: 'invited-5@example.com' }),
  ];
  const store = new Set(['booked1', 'booked3']);

  it('keeps the booked event whatever select says, and the invitation as before', () => {
    const kept = selectInvitations(events, {
      select: 'attendee',
      inviteAddress: DESK,
      receptionist: SLUG,
      booked: store,
    });
    expect(kept.map(({ uid }) => uid)).toEqual(['booked1@calendar.example.com', 'invited-5@example.com']);
  });

  it('keeps it with no address to look for, where nothing else is an invitation', () => {
    const kept = selectInvitations(events, { select: 'attendee', receptionist: SLUG, booked: store });
    expect(kept.map(({ uid }) => uid)).toEqual(['booked1@calendar.example.com']);
  });

  it('the mark alone is no invitation', () => {
    expect(selectInvitations(events, { select: 'attendee', receptionist: SLUG })).toEqual([]);
    expect(selectInvitations(events, { select: 'attendee', booked: store })).toEqual([]);
    expect(
      selectInvitations([booked(2, { event: 'forged-0002' })], {
        select: 'attendee',
        receptionist: SLUG,
        booked: store,
      }),
    ).toEqual([]);
  });

  it('every_event keeps the booked event too', () => {
    const kept = selectInvitations(events, { select: 'every_event', receptionist: SLUG, booked: store });
    expect(kept.map(({ uid }) => uid)).toContain('booked1@calendar.example.com');
  });
});

describe('the sync joins what was booked here (PANT-3220)', () => {
  it('stores the booked meeting and nothing else, and joins it', async () => {
    const rig = await inviteRig({
      meetings: { invite_address: undefined },
      receptionist: SLUG,
      booked: async () => new Set(['booked1']),
    });
    rig.calendar.events = [
      booked(1),
      booked(2, { event: 'forged-0002' }),
      booked(3, { receptionist: 'second-desk' }),
      other(4),
    ];
    expect(await rig.read()).toMatchObject({ ok: true, counts: { scheduled: 1 }, changed: 1 });
    const stored = await rig.all();
    expect(stored.map(({ eventUid }) => eventUid)).toEqual(['booked1@calendar.example.com']);
    // What is not booked here is dropped unread: no row, no event, nothing of its text anywhere.
    expect(JSON.stringify([stored, rig.events])).not.toContain('MARKER-PRIVATE');
    expect(rig.events).toHaveLength(1);

    rig.at(60 + 29.5);
    await rig.look();
    expect(rig.joins.map(({ eventUid }) => eventUid)).toEqual(['booked1@calendar.example.com']);
  });

  it('without the receptionist or its booking store, a marked event is not taken', async () => {
    const rig = await inviteRig({ meetings: { invite_address: undefined } });
    rig.calendar.events = [booked(1)];
    expect(await rig.read()).toMatchObject({ ok: true, counts: {}, changed: 0 });
    expect(await rig.all()).toEqual([]);
  });

  it('the limits and the join setting still apply (D50)', async () => {
    const rig = await inviteRig({
      meetings: { invite_address: undefined, max_joins_per_day: 1 },
      receptionist: SLUG,
      booked: async () => new Set(['booked1', 'booked2']),
    });
    rig.calendar.events = [booked(1), booked(2)];
    await rig.read();
    const states = await rig.states();
    expect(states).toHaveLength(2);
    expect(states).toEqual(
      expect.arrayContaining([
        ['scheduled', expect.anything()],
        ['held', 'daily_cap'],
      ]),
    );

    const off = await inviteRig({
      meetings: { invite_address: undefined, auto_join: 'off' },
      receptionist: SLUG,
      booked: async () => new Set(['booked1']),
    });
    off.calendar.events = [booked(1)];
    await off.read();
    expect(await off.states()).toEqual([['held', 'auto_join_off']]);
    off.at(60 + 30);
    await off.look();
    expect(off.joins).toEqual([]);
  });

  it('a dismissal stands', async () => {
    const rig = await inviteRig({
      meetings: { invite_address: undefined },
      receptionist: SLUG,
      booked: async () => new Set(['booked1']),
    });
    rig.calendar.events = [booked(1)];
    await rig.read();
    const [meeting] = await rig.all();
    await rig.store.move(meeting?.id as string, 'declined', { reason: 'operator' });
    await rig.read();
    expect(await rig.states()).toEqual([['declined', 'operator']]);
    rig.at(60 + 30);
    await rig.look();
    expect(rig.joins).toEqual([]);
  });
});
