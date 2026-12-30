// PANT-4311 (s45-order): two ways are never live in one meeting: not of two runs, two processes or two connections to
// the same file, not after a crash, and a recording on this computer counts as one of them. Also what a no ends.
import { hostname } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { createMeetingCaptureServices } from '../../src/core/meetings-capture.js';
import { createFakeCaptureSource } from '../../src/meetings/capture/sources.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { HOLDER_GONE_MS, heldElsewhere, holdWays, objectionTo, objectTo } from '../../src/meetings/way-claims.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';
import { hold, meetingStore, NOON, occurrence } from './store-rig.js';

const OTHER_LINK = 'https://example.zoom.us/j/00000000001';

async function rig() {
  const { db, store, again } = await meetingStore();
  const { id } = await store.put(occurrence(), hold);
  const holder = (file: ReceptionistStore, meeting = id) => {
    const held = holdWays(meeting, (run) => run(file));
    onCleanup(() => held.release());
    return held;
  };
  /** What another process of Cardea wrote about its own way into the meeting. */
  const elsewhere = (pid: number, seenAt: number) =>
    db.run(
      `insert into meeting_way_live (meeting_id, way, holder, host, pid, seen_at) values (?, 'browser', 'other', ?, ?, ?)
         on conflict (meeting_id) do update set holder = 'other', pid = excluded.pid, seen_at = excluded.seen_at`,
      [id, hostname(), pid, new Date(seenAt).toISOString()],
    );
  return { db, store, id, holder, elsewhere, other: await again() };
}

/** A process that is there, and one that is not: the parent of this one, and a number no system gives out. */
const THERE = process.ppid;
const GONE = 2 ** 30;

describe('one way into a meeting at a time (PANT-4311)', () => {
  it('two that start at the same moment: one gets in, on whichever connection', async () => {
    const r = await rig();
    for (let round = 0; round < 10; round += 1) {
      const both = [r.holder(r.db), r.holder(r.other)];
      const came = await Promise.all(both.map((one) => one.enter('browser')));
      expect(came.toSorted()).toEqual(['taken', 'yes']);
      const inside = both[came.indexOf('yes')];
      const outside = both[came.indexOf('taken')];
      // The one that is in goes on to its own next way; the other gets its turn once it is out.
      expect(await inside?.enter('dial_in')).toBe('yes');
      expect(await outside?.enter('hosted')).toBe('taken');
      await inside?.release();
      expect(await outside?.enter('hosted')).toBe('yes');
      await outside?.release();
    }
  });

  it('the same room under two meetings is one meeting', async () => {
    const r = await rig();
    const twin = await r.store.put(occurrence({ eventUid: 'twin@example.com' }), hold);
    const apart = await r.store.put(occurrence({ eventUid: 'apart@example.com', target: { link: OTHER_LINK } }), hold);
    expect(await r.holder(r.db).enter('browser')).toBe('yes');
    expect(await r.holder(r.other, twin.id).enter('hosted')).toBe('taken');
    expect(await r.holder(r.other, apart.id).enter('hosted')).toBe('yes');
  });

  it('another process that is in keeps the meeting; what a killed one left is taken over', async () => {
    const r = await rig();
    await r.elsewhere(THERE, Date.now());
    expect(await r.holder(r.db).enter('hosted')).toBe('taken');
    expect(await heldElsewhere(r.db)).toEqual(new Set([r.id]));

    // It is still there and has not said so for too long: that number is another program's by now.
    await r.elsewhere(THERE, Date.now() - HOLDER_GONE_MS - 1000);
    expect(await heldElsewhere(r.db)).toEqual(new Set());
    await r.elsewhere(GONE, Date.now());
    expect(await heldElsewhere(r.db)).toEqual(new Set());
    expect(await r.holder(r.db).enter('hosted')).toBe('yes');
  });

  it("a person's no is for good, on every connection; after stop recording only the way that is in goes back", async () => {
    const r = await rig();
    const inside = r.holder(r.db);
    expect(await inside.enter('browser')).toBe('yes');
    await objectTo(r.db, r.id, 'stop_recording', NOON);
    expect(await inside.enter('browser')).toBe('yes');
    expect(await inside.enter('dial_in')).toBe('no');
    await inside.release();
    expect(await r.holder(r.other).enter('browser')).toBe('no');
    await objectTo(r.other, r.id, 'removed', NOON);
    expect(await objectionTo(r.db, r.id)).toBe('stop_recording');
  });

  it('a recording on this computer is a way too: never beside another one', async () => {
    const home = makeHome();
    const system = await openSystemStore(home);
    onCleanup(() => system.close());
    const { slug } = await addReceptionist(home, system, 'studio');
    const file = await openReceptionistFile(home, slug);
    onCleanup(() => file.close());
    const { id } = await createMeetingStore(file.store, () => NOON).put(occurrence(), hold);
    const source = createFakeCaptureSource(() => NOON);
    const stt: StreamingStt = () => ({ push: () => {}, close: () => {} });
    const capture = createMeetingCaptureServices({
      now: () => NOON,
      live: { source: () => source, speech: async () => stt },
    });
    onCleanup(() => capture.closeAll());
    const by = { actor: 'operator', via: 'cli' } as const;
    const start = () => capture.start(home, slug, { id, tracks: 'room_and_mic', notice: 'aloud', source: 'auto' }, by);
    const joiner = holdWays(id, (run) => run(file.store));
    onCleanup(() => joiner.release());

    expect(await joiner.enter('browser')).toBe('yes');
    expect(JSON.stringify(await start())).toContain('Something else of Cardea is in this meeting now');
    expect(source.opened()).toEqual([]);
    await joiner.release();

    expect(await start()).toMatchObject({ ok: true });
    expect(await joiner.enter('browser')).toBe('taken');
    expect(await capture.stop(home, slug, { id, reason: 'done' }, by)).toMatchObject({ ok: true });
    await expect.poll(() => joiner.enter('browser')).toBe('yes');
  });
});
