// PANT-4313: rooms are used back to back, and only this meeting's words are taken from the service's transcript. Through
// the Google Meet adapter, the look-up and the store, against a fake Google and a moved clock. Invented rooms and names.
import { expect, it } from 'vitest';
import type { MeetingOccurrence } from '../../src/meetings/store.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { type LookDeps, lookForTranscripts } from '../../src/meetings/transcripts/look.js';
import { transcriptStatus } from '../../src/meetings/transcripts/status.js';
import { objectTo } from '../../src/meetings/way-claims.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import { type FakeConference, fakeMeet, meetTranscripts } from '../support/fake-google-meet.js';
import { join, MINUTE, meetingStore, NOON, occurrence } from './store-rig.js';

const CODE = 'aaa-bbbb-ccc';
const LINK = `https://meet.google.com/${CODE}`;
const START = NOON + 30 * MINUTE;
const HOUR = 60 * MINUTE;

type Line = [minute: number, text: string, came?: number];

/** Our meeting is from minute 0 to 30, unless said otherwise; minutes count from its planned start. */
async function world({ start = START, length = 30 } = {}) {
  const clock = { now: start };
  const { db, store, another } = await meetingStore(() => clock.now);
  const meet = fakeMeet();
  const at = (minute: number) => start + minute * MINUTE;
  const iso = (minute: number) => new Date(at(minute)).toISOString();
  const entry = async (from: number, to: number, more: Partial<MeetingOccurrence> = {}, file = db) => {
    const times = { startsAt: iso(from), endsAt: iso(to), originalStart: iso(from) };
    const target = { link: LINK };
    const given = { eventUid: `at-${from}@example.com`, platform: 'google_meet', target } as const;
    return (await createMeetingStore(file, () => clock.now).put(occurrence({ ...given, ...times, ...more }), join)).id;
  };
  const watch = (id: string) =>
    db.run("insert into meeting_transcripts (meeting_id, link, state, updated_at) values (?, ?, 'planned', ?)", [
      id,
      LINK,
      iso(0),
    ]);
  const id = await entry(0, length);
  await watch(id);
  const w = {
    db,
    id,
    clock,
    meet,
    another,
    entry,
    watch,
    at,
    /** People were in the room from one minute to another. */
    room: (from: number, to: number, lines: Line[], others: number[] = []) => {
      const conference: FakeConference = {
        code: CODE,
        from: at(from),
        to: at(to),
        lines: lines.map(([minute, text, came]) => ({
          at: at(minute),
          text,
          speaker: 'Dana Example',
          ...(came === undefined ? {} : { came: at(came) }),
        })),
        others: others.map(at),
      };
      meet.hold(conference);
    },
    /** Cardea could not go in. */
    async missed(meeting = id) {
      await store.move(meeting, 'joining', {});
      await store.move(meeting, 'failed', { reason: 'unreachable' });
    },
    /** Looks each minute until so long after the planned end. */
    async look(until = 2 * HOUR, more: Partial<LookDeps> = {}) {
      clock.now = at(length);
      for (; clock.now < at(length) + until; clock.now += MINUTE)
        await lookForTranscripts(db, {
          now: () => clock.now,
          signal: new AbortController().signal,
          open: async () => ({
            opened: [
              { id: 'meeting_transcript.google-meet', transcripts: meetTranscripts(meet, { now: () => clock.now }) },
            ],
            close: async () => {},
          }),
          ...more,
        });
    },
    async words(meeting = id) {
      const rows = await db.all<{ text: string }>(
        'select t.text from call_turns t join calls c on c.id = t.call_id where c.meeting_id = ? order by t.at_ms',
        [meeting],
      );
      return rows.map(({ text }) => text);
    },
    says: async (meeting = id) =>
      (await transcriptStatus(db, { id: meeting, platform: 'google_meet' }, clock.now)).says,
    async nothing(why: string) {
      expect(await w.words()).toEqual([]);
      expect(await db.all('select * from call_notes')).toEqual([]);
      expect(await w.says()).toContain(why);
    },
  };
  return w;
}
const NOT_HELD = 'not that they came for this meeting';
const NO_BEFORE = 'somebody said no in the meeting before this one';

it('the group before only ran over and this meeting never took place: nothing is taken, and it says so', async () => {
  for (const known of [true, false]) {
    const w = await world();
    if (known) await w.entry(-60, 0);
    await w.missed();
    w.room(-60, 3, [
      [-55, 'A private 1'],
      [-20, 'A private 2'],
      [2, 'A overrun'],
    ]);
    await w.look();
    await w.nothing(NOT_HELD);
  }
});

it('it ran over for long, and nobody came in for this one: nothing is taken', async () => {
  const w = await world();
  await w.missed();
  w.room(-60, 25, [
    [-20, 'A private'],
    [15, 'A overrun'],
  ]);
  await w.look();
  await w.nothing(NOT_HELD);
});

it('the room was never empty between two meetings: only from when somebody came in for this one', async () => {
  const w = await world();
  await w.entry(-60, 0);
  await w.missed();
  w.room(-60, 30, [
    [-55, 'A private 1'],
    [-1, 'A private 2'],
    [0.5, 'A goodbye'],
    [3, 'Ours.', 2],
    [20, 'Ours too.', 2],
  ]);
  await w.look();
  expect(await w.words()).toEqual(['Ours.', 'Ours too.']);
});

it('the next group comes in before this one is over, in the same session or in one of its own', async () => {
  for (const [known, own] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ]) {
    const w = await world();
    if (known) await w.entry(30, 60);
    await w.missed();
    const theirs: Line[] = [
      [26, 'B early', 25],
      [31, 'B private', 25],
    ];
    if (own) {
      w.room(0, 24, [[1, 'Ours.']]);
      w.room(25, 60, theirs);
    } else w.room(0, 60, [[1, 'Ours.'], ...theirs]);
    await w.look(3 * HOUR);
    expect(await w.words(), JSON.stringify([known, own])).toEqual(['Ours.']);
  }
});

it('somebody said no in the meeting before, and the room was never empty: nothing, also when it is known elsewhere', async () => {
  for (const elsewhere of [false, true]) {
    const w = await world();
    const file: ReceptionistStore = elsewhere ? await w.another('annex') : w.db;
    const before = await w.entry(-60, 0, {}, file);
    await objectTo(file, before, 'refused', w.at(-59));
    await w.missed();
    w.room(-60, 30, [
      [-55, 'A private'],
      [3, 'Ours.', 2],
    ]);
    await w.look();
    await w.nothing(NO_BEFORE);
  }
});

it('that no counts for a meeting that ran over into this one, and not for a session of its own', async () => {
  const over = await world();
  const before = await over.entry(-90, -30);
  const store = createMeetingStore(over.db, () => over.clock.now);
  over.clock.now = over.at(-90);
  await store.move(before, 'joining', {});
  await store.move(before, 'in_meeting', {});
  over.clock.now = over.at(4);
  await store.move(before, 'ended', { reason: 'removed' });
  await over.missed();
  over.room(-20, 30, [[10, 'Ours, or theirs.', 9]]);
  await over.look();
  await over.nothing(NO_BEFORE);

  const own = await world();
  await objectTo(own.db, await own.entry(-60, 0), 'refused', own.at(-59));
  await own.missed();
  own.room(-60, 0, [[-55, 'A private']]);
  own.room(1, 30, [[3, 'Ours.']]);
  await own.look();
  expect(await own.words()).toEqual(['Ours.']);
});

it('an entry that was over by the start is the meeting before, however close it was: a no in it counts', async () => {
  const theirs: Line[] = [
    [-3.5, 'Before it.'],
    [3, 'Ours, or theirs.', 1],
  ];
  for (const objects of [true, false]) {
    // Gone into by hand three minutes early, and out again a minute later.
    const hand = await world();
    hand.clock.now = hand.at(-3);
    const early = await hand.entry(-3, 237, { origin: 'operator' });
    const store = createMeetingStore(hand.db, () => hand.clock.now);
    await store.move(early, 'joining', {});
    hand.clock.now = hand.at(-2);
    await store.move(early, 'failed', { reason: objects ? 'not_admitted' : 'unreachable' });
    await hand.missed();
    hand.room(-4, 30, theirs);
    await hand.look();
    if (objects) await hand.nothing(NO_BEFORE);
    else expect(await hand.words()).toEqual(['Ours, or theirs.']);

    for (const from of [-4, -6]) {
      const planned = await world();
      const before = await planned.entry(from, 0);
      if (objects) await objectTo(planned.db, before, 'removed', planned.at(-1));
      await planned.missed();
      planned.room(from, 30, theirs);
      await planned.look();
      if (objects) await planned.nothing(NO_BEFORE);
      else expect(await planned.words()).toEqual(['Ours, or theirs.']);
    }
  }
});

it('people who come early and stay came for this meeting, when no other one is known before it', async () => {
  const said: Line[] = [
    [-6, 'Too early to count.', -7],
    [-0.5, 'Hello.', -7],
    [2, 'Ours.', -1],
  ];
  const w = await world();
  // Yesterday's on the same link says nothing about today.
  await w.entry(-24 * 60, -24 * 60 + 30);
  await w.missed();
  w.room(-7, 30, said);
  await w.look();
  expect(await w.words()).toEqual(['Hello.', 'Ours.']);

  const all = await world();
  await all.missed();
  all.room(-8, 30, [[2, 'Everybody was there.']]);
  await all.look();
  expect(await all.words()).toEqual(['Everybody was there.']);

  // Opened long before: the one who came for this one shows that it took place, and its lines count from the start.
  const long = await world();
  await long.missed();
  long.room(-40, 30, [
    [-2, 'Before.'],
    [2, 'Ours.', -8],
  ]);
  await long.look();
  expect(await long.words()).toEqual(['Ours.']);

  // With a meeting known until then, it was that one's.
  const known = await world();
  await known.entry(-60, 0);
  await known.missed();
  known.room(-8, 30, [[2, 'Theirs, or ours.']]);
  await known.look();
  await known.nothing(NOT_HELD);
});

it('people came only in the last minutes: nothing is taken, and no other meeting is claimed', async () => {
  const w = await world();
  await w.missed();
  w.room(26, 50, [[27, 'Late, or the next one.']]);
  await w.look();
  await w.nothing(NOT_HELD);
  expect(await w.says()).not.toContain('another meeting');
});

it('a part is left out: the page says from when to when the lines are', async () => {
  const w = await world();
  await w.missed();
  w.room(0, 50, [
    [3, 'Ours.'],
    [24, 'Ours still.'],
    [40, 'After it.'],
  ]);
  await w.look();
  expect(await w.words()).toEqual(['Ours.', 'Ours still.']);
  const clock = (minute: number) =>
    new Date(w.at(minute)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  expect(await w.says()).toContain(`Only what was said from ${clock(3)} to ${clock(24)} is taken`);

  const whole = await world();
  await whole.missed();
  whole.room(0, 30, [[3, 'Ours.']]);
  await whole.look();
  expect(await whole.says()).not.toContain('Only what was said');
});

it('with a session of its own that began late: that one, and nothing of the one that ran over', async () => {
  const w = await world();
  await w.entry(-60, 0);
  await w.missed();
  w.room(-60, 9, [
    [-20, 'A private'],
    [6, 'A latecomer', 4],
  ]);
  w.room(12, 40, [
    [13, 'Ours.'],
    [28, 'Ours too.'],
  ]);
  await w.look();
  expect(await w.words()).toEqual(['Ours.', 'Ours too.']);
});

it('a meeting that repeats on one link takes only its own day', async () => {
  const w = await world();
  const DAY = 24 * 60;
  const series = { eventUid: 'at-0@example.com' };
  await w.entry(-DAY, -DAY + 30, series);
  await w.entry(DAY, DAY + 30, series);
  await w.missed();
  w.room(-DAY, -DAY + 30, [[-DAY + 1, 'Yesterday.']]);
  w.room(0, 30, [[1, 'Today.']]);
  await w.look();
  expect(await w.words()).toEqual(['Today.']);
  // Today it did not take place: yesterday's is not taken for it.
  const none = await world();
  await none.missed();
  none.room(-DAY, -DAY + 30, [[-DAY + 1, 'Yesterday.']]);
  await none.look(25 * HOUR);
  expect(await none.words()).toEqual([]);
});

it('across midnight, each side of it is its own', async () => {
  const start = Date.parse('2027-03-03T00:00:00.000Z');
  const w = await world({ start });
  await w.entry(-30, 0);
  await w.missed();
  w.room(-30, 30, [
    [-10, 'Before midnight.'],
    [5, 'After midnight.', 1],
  ]);
  await w.look();
  expect(await w.words()).toEqual(['After midnight.']);
  const over = await world({ start: start - 15 * MINUTE });
  await over.missed();
  over.room(0, 30, [
    [10, 'Before midnight.'],
    [20, 'After midnight.'],
  ]);
  await over.look();
  expect(await over.words()).toEqual(['Before midnight.', 'After midnight.']);
});

it('two short ones in one hour: each gets its own words', async () => {
  for (const unbroken of [true, false]) {
    const w = await world({ length: 10 });
    const second = await w.entry(10, 20);
    await w.watch(second);
    await w.missed();
    await w.missed(second);
    const first: Line[] = [
      [1, 'First.'],
      [9, 'First, still.'],
    ];
    const other: Line[] = [
      [11, 'Second.', 10],
      [19, 'Second, still.', 10],
    ];
    if (unbroken) w.room(0, 20, [...first, ...other]);
    else {
      w.room(0, 9.5, first);
      w.room(10, 20, other);
    }
    await w.look();
    expect(await w.words()).toEqual(['First.', 'First, still.']);
    expect(await w.words(second)).toEqual(['Second.', 'Second, still.']);
  }
});

it('what is known of the room changes while Google is asked: nothing of that answer is stored', async () => {
  const w = await world();
  await w.missed();
  w.room(-60, 30, [
    [-20, 'A private'],
    [3, 'A or ours.', 2],
  ]);
  const { fetch } = w.meet;
  w.meet.fetch = async (input, init) => {
    if (String(input).includes('/entries') && w.meet.asked.length < 6)
      await objectTo(w.db, await w.entry(-60, 0), 'refused', w.at(-1));
    return fetch(input, init);
  };
  await w.look();
  await w.nothing(NO_BEFORE);
});
