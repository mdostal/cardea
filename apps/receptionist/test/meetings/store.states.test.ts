// J3.29: every move between two states, tried once; only the documented table succeeds.
import { describe, expect, it } from 'vitest';
import {
  MEETING_MOVES,
  MEETING_STORE_STATES,
  MeetingMoveError,
  type MeetingStoreState,
} from '../../src/meetings/store.js';
import { hold, join, meetingStore, occurrence } from './store-rig.js';

/** The table of docs/meetings.md, written out again so a change of one is noticed. */
const DOCUMENTED: Record<MeetingStoreState, MeetingStoreState[]> = {
  held: ['held', 'scheduled', 'declined', 'missed', 'cancelled', 'skipped'],
  scheduled: ['held', 'declined', 'joining', 'missed', 'cancelled', 'skipped', 'failed'],
  joining: ['joining', 'in_meeting', 'ended', 'failed'],
  in_meeting: ['joining', 'ended', 'failed'],
  skipped: ['skipped', 'held', 'scheduled', 'cancelled'],
  declined: [],
  ended: [],
  missed: ['held', 'scheduled'],
  cancelled: ['held', 'scheduled'],
  failed: [],
};

/** The moves that lead from a new meeting to each state. */
const WAY_TO: Record<MeetingStoreState, MeetingStoreState[]> = {
  held: [],
  scheduled: ['scheduled'],
  declined: ['declined'],
  joining: ['scheduled', 'joining'],
  in_meeting: ['scheduled', 'joining', 'in_meeting'],
  ended: ['scheduled', 'joining', 'in_meeting', 'ended'],
  missed: ['missed'],
  cancelled: ['cancelled'],
  skipped: ['skipped'],
  failed: ['scheduled', 'failed'],
};

describe('meeting states (J3.29)', () => {
  it('only documented state moves', async () => {
    expect(MEETING_MOVES).toEqual(DOCUMENTED);
    const { store } = await meetingStore();
    let n = 0;
    for (const from of MEETING_STORE_STATES) {
      for (const to of MEETING_STORE_STATES) {
        const uid = `event-${++n}@example.com`;
        const { id } = await store.put(occurrence({ eventUid: uid }), hold);
        for (const step of WAY_TO[from]) await store.move(id, step, {});
        const before = { row: await store.get(id), history: await store.history(id), target: await store.target(id) };
        expect(before.row?.state).toBe(from);

        if (DOCUMENTED[from].includes(to)) {
          await store.move(id, to, { reason: 'operator' });
          expect(await store.get(id)).toMatchObject({ state: to, reason: 'operator' });
          const history = await store.history(id);
          expect(history.slice(0, -1)).toEqual(before.history);
          expect(history.at(-1)).toMatchObject({ state: to, reason: 'operator' });
        } else {
          await expect(store.move(id, to, { reason: 'operator' })).rejects.toThrow(MeetingMoveError);
          expect({
            row: await store.get(id),
            history: await store.history(id),
            target: await store.target(id),
          }).toEqual(before);
        }
      }
    }
  });

  it('the way in is deleted with the move that makes it useless', async () => {
    const { store } = await meetingStore();
    for (const state of MEETING_STORE_STATES) {
      const { id } = await store.put(occurrence({ eventUid: `${state}@example.com` }), hold);
      for (const step of WAY_TO[state]) await store.move(id, step, {});
      const kept = ['held', 'scheduled', 'joining', 'in_meeting'].includes(state);
      expect(await store.target(id), state).toEqual(kept ? occurrence().target : undefined);
    }
  });

  it('a failed second write takes the move back with it', async () => {
    const { store } = await meetingStore();
    const { id } = await store.put(occurrence(), hold);
    const broken = store.move(id, 'declined', {}, async () => {
      throw new Error('the audit row could not be written');
    });
    await expect(broken).rejects.toThrow('audit row');
    expect(await store.get(id)).toMatchObject({ state: 'held' });
    expect(await store.target(id)).toBeDefined();
  });

  it('what a stopped service left open is closed when the next one starts', async () => {
    const { store } = await meetingStore();
    const { id } = await store.put(occurrence(), join);
    await store.move(id, 'joining', { joinerId: 'channel.example' });
    const { id: waiting } = await store.put(occurrence({ eventUid: 'event-0002@example.com' }), join);
    expect((await store.closeAbandoned()).map((one) => one.id)).toEqual([id]);
    expect(await store.get(id)).toMatchObject({ state: 'failed', reason: 'lost', joinerId: 'channel.example' });
    expect(await store.get(waiting)).toMatchObject({ state: 'scheduled' });
    expect(await store.closeAbandoned()).toEqual([]);
  });
});
