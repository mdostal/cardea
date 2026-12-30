// PANT-2888: a meeting in a browser that would not fit in memory is held with a message, before
// anything is stored or started, instead of slowing every meeting and call on the machine.
import { afterEach, describe, expect, it } from 'vitest';
import { SEAT_BUDGET } from '../../src/core/seat-memory.js';
import { SLUG } from '../support/fake-providers.js';
import { LINK, type MeetingsHome, meetingsHome, person, SPARE_JOINER } from './meetings-home.js';

const MB = 1024 * 1024;
// The service, its reserve, and two meetings in a browser.
const SIZED_FOR_TWO = (SEAT_BUDGET.idleMb + SEAT_BUDGET.reserveMb + 2 * SEAT_BUDGET.seatMb) * MB;

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('meetings held for memory (PANT-2888)', () => {
  it('a third meeting in a browser is held on a machine sized for two', async () => {
    // Free memory is ample; the size of the machine is what holds the third.
    const memory = () => ({ totalBytes: SIZED_FOR_TWO, availableBytes: SIZED_FOR_TWO - SEAT_BUDGET.idleMb * MB });
    h = await meetingsHome({ memory });
    await h.addJoiner();
    // The receptionist may be in three meetings at once and the install in five: memory is the limit here.
    await h.must(['settings', 'set', SLUG, 'meetings.max_concurrent_meetings', '3'], person);
    const service = await h.start();
    // Each a meeting of its own: two ways into the same one are never live at once (PANT-4311).
    let room = 0;
    const join = () => {
      room += 1;
      return service.confirmed('meetings.join', { slug: SLUG, way_in: LINK.replace('/j/0', `/j/${room}`) });
    };

    const ids: string[] = [];
    for (const _ of [1, 2]) {
      const joined = await join();
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      ids.push(joined.body.data.id);
    }
    await expect
      .poll(() => h?.states())
      .toEqual([
        ['in_meeting', null],
        ['in_meeting', null],
      ]);

    const third = await join();
    expect(third.status, JSON.stringify(third.body)).toBe(400);
    expect(third.body.error.message).toMatch(
      /this machine has memory for 2 meetings in a browser, and 2 are running \(a seat needs 1300 MB; install setting meeting_seat_mb\)/,
    );
    // Nothing was stored for it and no third browser was started.
    expect(await h.states()).toEqual([
      ['in_meeting', null],
      ['in_meeting', null],
    ]);
    expect(h.link.media).toHaveLength(2);

    // Once a meeting is left, its seat is free again.
    expect((await service.call('meetings.leave', { slug: SLUG, id: ids[0] })).body.data.state).toBe('ended');
    const again = await join();
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  it('a meeting joined without a browser takes no seat', async () => {
    h = await meetingsHome({ memory: () => ({ totalBytes: 512 * MB, availableBytes: 0 }) });
    await h.addJoiner(SPARE_JOINER);
    const service = await h.start();
    const answer = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  });
});
