// PANT-2766: networking mode and the once-per-room intro claim are kept per meeting, across a rejoin.
import { describe, expect, it } from 'vitest';
import { createMeetingNetworkingStore } from '../../../src/meetings/networking/store.js';
import { meetingStore } from '../store-rig.js';

describe('meeting networking store (PANT-2766)', () => {
  it('keeps the mode and claims each room once', async () => {
    const { db, store: meetings } = await meetingStore();
    const meetingId = (
      await meetings.putImported({
        title: 'Example mixer',
        startsAt: '2027-03-02T12:00:00.000Z',
        endsAt: '2027-03-02T13:00:00.000Z',
        platform: 'google_meet',
      })
    ).id;
    const networking = createMeetingNetworkingStore(db, () => Date.UTC(2026, 0, 1));
    expect(await networking.mode(meetingId)).toBe('standard');
    await networking.setMode(meetingId, 'networking');
    await networking.setMode(meetingId, 'networking');
    expect(await networking.mode(meetingId)).toBe('networking');

    expect(await networking.claim(meetingId, 0)).toBe(true);
    expect(await networking.claim(meetingId, 0)).toBe(false);
    expect(await networking.claim(meetingId, 2)).toBe(true);
    await networking.record(meetingId, 0, 'posted');
    // A second store over the same database, as after a rejoin or a restart, still sees the claims.
    const again = createMeetingNetworkingStore(db);
    expect(await again.claim(meetingId, 0)).toBe(false);
    expect(await again.rooms(meetingId)).toEqual([
      { room: 0, outcome: 'posted', at: '2026-01-01T00:00:00.000Z' },
      { room: 2, outcome: 'invited', at: '2026-01-01T00:00:00.000Z' },
    ]);

    await networking.setMode(meetingId, 'standard');
    expect(await networking.mode(meetingId)).toBe('standard');
    await db.run('delete from meetings where id = ?', [meetingId]);
    expect(await networking.rooms(meetingId)).toEqual([]);
  });
});
