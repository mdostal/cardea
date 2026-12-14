// J3.73: a process died with one meeting at the door and one inside. The next start closes both, tells
// each joiner to leave, and goes back into neither: nobody knows what the meeting heard.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingStateEvent } from '../../src/events/types.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { LINK_JOINER, SPARE_JOINER } from '../operations/meetings-home.js';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

// The service says what it found before anyone can follow it, so its bus is listened to from its birth.
const seen = vi.hoisted((): MeetingStateEvent[] => []);
vi.mock(import('../../src/events/bus.js'), async (load) => {
  const real = await load();
  return {
    ...real,
    createEventBus(opts) {
      const bus = real.createEventBus(opts);
      bus.subscribeMeetings({ scopeId: 'studio' }, (event) => void seen.push(event));
      return bus;
    },
  };
});

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  seen.length = 0;
});

describe('after a process that died (J3.73)', () => {
  it('a restart cleans up and does not rejoin', async () => {
    h = await calendarHome();
    await h.addJoiner(SPARE_JOINER);
    const waiting = await h.hold({ eventUid: 'waiting@example.com', startsAt: new Date(h.in(0)).toISOString() });
    const inside = await h.hold({ eventUid: 'inside@example.com', startsAt: new Date(h.in(-5)).toISOString() });
    await h.withStore(async (_meetings, store) => {
      const meetings = createMeetingStore(store);
      for (const id of [waiting, inside]) await meetings.move(id, 'scheduled', { reason: 'operator' });
      await meetings.move(waiting, 'joining', { joinerId: LINK_JOINER });
      await meetings.move(inside, 'joining', { joinerId: SPARE_JOINER });
      await meetings.move(inside, 'in_meeting', { joinerId: SPARE_JOINER });
    });
    // Both are still on the calendar, with a trusted organiser, and not over.
    const both = ['waiting@example.com', 'inside@example.com'];
    const rows = await h.withStore((meetings) => meetings.list(10));
    h.calendar.events = both.map((uid) => {
      const row = rows.find(({ eventUid }) => eventUid === uid);
      const originalStart = row?.originalStart as string;
      return invite(Date.parse(row?.startsAt as string), { uid, originalStart });
    });

    const service = await h.open();
    await h.pass(2 * MINUTE);
    await h.pass(10 * MINUTE);
    expect(await h.states()).toEqual([
      ['failed', 'lost'],
      ['failed', 'lost'],
    ]);
    expect(h.link.leaveCalls).toEqual([{ meetingId: waiting, reason: 'lost' }]);
    expect(h.spare.leaveCalls).toEqual([{ meetingId: inside, reason: 'lost' }]);
    expect(h.link.joinCalls + h.spare.joinCalls).toBe(0);
    expect(h.calendar.reads.length).toBeGreaterThan(1);
    expect(seen.map(({ meetingId, data }) => [meetingId, data.state, data.reason]).sort()).toEqual(
      [waiting, inside].map((id) => [id, 'failed', 'lost']).sort(),
    );
    const { calls } = (await service.call('calls.list', { slug: SLUG })).body.data;
    expect(calls).toEqual([]);
  });
});
