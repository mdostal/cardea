// PANT-2758: the meeting chat store that imports and the live reader (PANT-2761) share. A message is
// stored once by its dedupe key, whichever way it came; a meeting's chat goes with the meeting.
import { describe, expect, it } from 'vitest';
import { placeTimes } from '../../../src/core/meetings-chat.js';
import { parseChat } from '../../../src/meetings/chat/parse.js';
import { createMeetingChatStore } from '../../../src/meetings/chat/store.js';
import { localDate, wallClock } from '../../../src/meetings/chat/time.js';
import { chatDedupeKey, type MeetingChatMessage } from '../../../src/meetings/chat/types.js';
import { deleteMeetings, purgePastMeetings } from '../../../src/meetings/store.js';
import { meetingStore, NOON } from '../store-rig.js';

const message = (meetingId: string, change: Partial<MeetingChatMessage> = {}): MeetingChatMessage => {
  const base = { author: 'Ada Example', at: '2027-03-02T12:05:00.000Z', text: 'Hello from ada@example.com' };
  const draft = { ...base, ...change };
  return { meetingId, source: 'import', dedupeKey: chatDedupeKey(draft), ...draft, ...change };
};

describe('the meeting chat store', () => {
  it('stores a message once, whether it was imported or read live', async () => {
    const { db, store } = await meetingStore();
    const meeting = await store.putImported({
      title: 'Example call',
      startsAt: '2027-03-02T12:00:00.000Z',
      endsAt: '2027-03-02T12:30:00.000Z',
      platform: 'google_meet',
    });
    const chats = createMeetingChatStore(db, () => NOON);

    expect(await chats.add(meeting.id, [message(meeting.id), message(meeting.id, { text: 'Second' })])).toEqual({
      added: 2,
      duplicates: 0,
    });
    // Read live: seconds on the clock, spaces and the case of the name differ; the words do not.
    const live = message(meeting.id, {
      source: 'live',
      author: 'ada example ',
      at: '2027-03-02T12:05:41.000Z',
      text: 'Hello  from\nada@example.com',
    });
    const after = message(meeting.id, { source: 'live', at: '2027-03-02T12:06:00.000Z', text: 'Third' });
    expect(await chats.add(meeting.id, [live, after])).toEqual({ added: 1, duplicates: 1 });

    const stored = await chats.list(meeting.id, { limit: 10 });
    expect(stored.map(({ seq, source, text }) => [seq, source, text])).toEqual([
      [1, 'import', 'Hello from ada@example.com'],
      [2, 'import', 'Second'],
      [3, 'live', 'Third'],
    ]);
    expect(await chats.list(meeting.id, { limit: 1, after: 1 })).toMatchObject([{ seq: 2 }]);
    expect(await chats.count(meeting.id)).toBe(3);
    expect(await chats.known(meeting.id, [live.dedupeKey, 'none'])).toBe(1);
    // A message names its meeting.
    await expect(chats.add(meeting.id, [message('another')])).rejects.toThrow('another meeting');
  });

  it('the imported meeting is over, never joined, and its chat goes with it', async () => {
    const { db, store } = await meetingStore();
    const made = await store.putImported({
      title: 'Example call',
      startsAt: '2027-02-01T18:00:00.000Z',
      endsAt: '2027-02-01T19:00:00.000Z',
      platform: 'zoom',
    });
    expect(made).toMatchObject({
      origin: 'operator',
      state: 'ended',
      reason: 'imported',
      wayIn: 'none',
      joinerId: null,
    });
    expect(await store.history(made.id)).toMatchObject([{ state: 'ended', reason: 'imported' }]);
    expect(await store.due('2027-12-31T00:00:00.000Z')).toEqual([]);
    expect(await store.closeAbandoned()).toEqual([]);

    const chats = createMeetingChatStore(db);
    await chats.add(made.id, [message(made.id)]);
    await purgePastMeetings(db, '2027-02-01T00:00:00.000Z');
    expect(await chats.count(made.id)).toBe(1);
    await purgePastMeetings(db, '2027-03-01T00:00:00.000Z');
    expect(await store.get(made.id)).toBeUndefined();
    expect(await chats.count(made.id)).toBe(0);

    const other = await store.putImported({
      title: 'Other',
      startsAt: made.startsAt,
      endsAt: made.endsAt,
      platform: 'teams',
    });
    await chats.add(other.id, [message(other.id)]);
    await deleteMeetings(db, [other.id]);
    expect(await chats.count(other.id)).toBe(0);
  });
});

describe('placing the times of a chat', () => {
  const zone = 'Europe/Berlin';

  it('puts clock times on the meeting day, and after midnight on the next', () => {
    const parsed = parseChat('Ada Example\n11:58 PM\nlate\nBo Example\n12:03 AM\nlater\nAda Example\n12:10 AM\nlatest');
    if (!parsed.ok) throw new Error(parsed.reason);
    const date = { year: 2027, month: 3, day: 2 };
    const times = placeTimes(parsed.chat, { date, startMs: wallClock(date, 0, zone) }, zone).map((ms) =>
      new Date(ms).toISOString(),
    );
    expect(times).toEqual(['2027-03-02T22:58:00.000Z', '2027-03-02T23:03:00.000Z', '2027-03-02T23:10:00.000Z']);
  });

  it('counts offsets from the start of the meeting', () => {
    const parsed = parseChat('00:00:12\tAda Example:\thi\n01:00:00\tBo Example:\tbye');
    if (!parsed.ok) throw new Error(parsed.reason);
    const startMs = Date.parse('2027-03-02T17:30:00.000Z');
    const times = placeTimes(parsed.chat, { date: localDate(startMs, zone), startMs }, zone);
    expect(times.map((ms) => new Date(ms).toISOString())).toEqual([
      '2027-03-02T17:30:12.000Z',
      '2027-03-02T18:30:00.000Z',
    ]);
  });

  it('keeps the wall clock across a change of the clocks', () => {
    // Berlin moves to summer time on 28 March 2027.
    expect(new Date(wallClock({ year: 2027, month: 3, day: 27 }, 10 * 3600, zone)).toISOString()).toBe(
      '2027-03-27T09:00:00.000Z',
    );
    expect(new Date(wallClock({ year: 2027, month: 3, day: 28 }, 10 * 3600, zone)).toISOString()).toBe(
      '2027-03-28T08:00:00.000Z',
    );
  });
});
