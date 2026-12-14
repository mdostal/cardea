// J3.39: leaving works on a meeting in progress and on a join under way, once.
import { afterEach, describe, expect, it } from 'vitest';
import { createMeetingStore } from '../../src/meetings/store.js';
import { SLUG } from '../support/fake-providers.js';
import { LINK, type MeetingsHome, meetingsHome, OTHER_SLUG } from './meetings-home.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('meetings.leave (J3.39)', () => {
  it('leave is immediate and repeatable', async () => {
    h = await meetingsHome();
    await h.addJoiner();
    const service = await h.start();
    const joined = async () => {
      const answer = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.body.data.id as string;
    };
    const leave = async (input: Record<string, unknown>) =>
      (await service.call('meetings.leave', { slug: SLUG, ...input })).body.data;

    const first = await joined();
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);
    // Another receptionist cannot end it (D10).
    expect((await service.call('meetings.leave', { slug: OTHER_SLUG, id: first })).status).toBe(400);
    expect(await leave({ id: first })).toEqual({ id: first, state: 'ended', changed: true });
    expect(await leave({ id: first })).toEqual({ id: first, state: 'ended', changed: false });
    expect(h.link.leaveCalls).toEqual([{ meetingId: first, reason: 'operator' }]);

    // Held at the door: stopping the join ends it without a word said.
    h.link.script({ state: 'hold' });
    const second = await joined();
    expect(await leave({ id: second })).toEqual({ id: second, state: 'ended', changed: true });
    expect(await leave({ id: second })).toEqual({ id: second, state: 'ended', changed: false });
    expect(h.link.leaveCalls.slice(1)).toEqual([{ meetingId: second, reason: 'cancelled' }]);
    expect(h.link.media).toHaveLength(1);

    h.link.script({ state: 'joined' });
    const third = await joined();
    await expect.poll(() => h?.link.media.length).toBe(2);
    expect((await leave({ id: third, handed_over: true })).state).toBe('ended');
    expect(await h.states()).toEqual([
      ['ended', 'handed_over'],
      ['ended', 'cancelled'],
      ['ended', 'operator'],
    ]);
    const { calls } = (await service.call('calls.list', { slug: SLUG })).body.data;
    expect(calls.map((call: { leave_reason: string }) => call.leave_reason)).toEqual(['handed_over', 'operator']);
    expect((await h.audit()).filter((row) => row.reason === 'leave')).toHaveLength(3);
  });

  it('a service that stops leaves its meetings, and the next start closes what one that died left open', async () => {
    h = await meetingsHome();
    await h.addJoiner();
    const service = await h.start();
    await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
    await expect.poll(() => h?.states()).toEqual([['in_meeting', null]]);
    await h.started.shift()?.close();
    expect(await h.states()).toEqual([['ended', 'drain']]);
    expect(h.link.effectiveLeaves).toBe(1);

    const lost = await h.hold();
    await h.withStore(async (_meetings, store) => {
      const meetings = createMeetingStore(store);
      await meetings.move(lost, 'scheduled', { reason: 'operator' });
      await meetings.move(lost, 'joining', {});
    });
    await h.start();
    expect((await h.states())[0]).toEqual(['failed', 'lost']);
  });
});
