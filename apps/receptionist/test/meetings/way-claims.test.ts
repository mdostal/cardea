// PANT-4311 (s45-order): two ways are never live in one meeting: not of two runs, two processes or two connections to
// the same file, not after a crash, and a recording on this computer counts as one of them. Also what a no ends.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { createMeetingCaptureServices } from '../../src/core/meetings-capture.js';
import { createFakeCaptureSource } from '../../src/meetings/capture/sources.js';
import { createMeetingStore, type MeetingOccurrence } from '../../src/meetings/store.js';
import { heldElsewhere, holdWays, objectionTo, objectTo } from '../../src/meetings/way-claims.js';
import { HOLDER_GONE_MS, RENEW_MS } from '../../src/meetings/ways-live.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';
import { at, hold, LINK, MINUTE, meetingStore, NOON, occurrence } from './store-rig.js';

const OTHER_LINK = 'https://example.zoom.us/j/00000000001';

async function rig() {
  const { db, store, home, again, another } = await meetingStore();
  const { id } = await store.put(occurrence(), hold);
  const holder = (file: ReceptionistStore, meeting = id, opts: Parameters<typeof holdWays>[2] = {}) => {
    const held = holdWays(meeting, (run) => run(file), opts);
    onCleanup(() => held.release());
    return held;
  };
  const registry = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  onCleanup(() => registry.close());
  /** What another running Cardea wrote about its own way into the meeting. */
  const elsewhere = (seenAt: number) =>
    registry.run(
      `insert into meeting_ways_live (holder, receptionist_id, meeting_id, way, start_id, seen_at)
         values ('other', ?, ?, 'browser', 'another-start', ?) on conflict (holder) do update set seen_at = excluded.seen_at`,
      [db.receptionistId, id, new Date(seenAt).toISOString()],
    );
  return { db, store, id, holder, registry, elsewhere, another, other: await again() };
}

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

  it('another running Cardea keeps the meeting while it says that it is there, whatever its host and process are', async () => {
    const r = await rig();
    await r.elsewhere(Date.now());
    expect(await r.holder(r.db).enter('hosted')).toBe('taken');
    expect(await heldElsewhere(r.db)).toEqual(new Set([r.id]));

    // Killed: nothing says so but that it is not heard of any more.
    await r.elsewhere(Date.now() - HOLDER_GONE_MS - 1000);
    expect(await heldElsewhere(r.db)).toEqual(new Set());
    expect(await r.holder(r.db).enter('hosted')).toBe('yes');
    const columns = await r.registry.all<{ name: string }>("select name from pragma_table_info('meeting_ways_live')");
    expect(columns.map(({ name }) => name)).not.toEqual(expect.arrayContaining(['pid']));
  });

  it('one that was taken over for being silent too long hears it, and goes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onCleanup(() => void vi.useRealTimers());
    const r = await rig();
    let lost = 0;
    expect(await r.holder(r.db, r.id, { lost: () => (lost += 1) }).enter('browser')).toBe('yes');
    vi.advanceTimersByTime(RENEW_MS);
    await r.db.get('select 1');
    expect(lost).toBe(0);
    await r.registry.run('delete from meeting_ways_live');
    await r.elsewhere(Date.now());
    vi.advanceTimersByTime(RENEW_MS);
    await expect.poll(() => lost).toBe(1);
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

  it('two receptionists of one install are never in one room, and the second says who is there', async () => {
    const r = await rig();
    const annex = await r.another('annex');
    const twin = await createMeetingStore(annex, () => NOON).put(occurrence({ target: { link: `${LINK}&x=1` } }), hold);
    const first = r.holder(r.db);
    const second = r.holder(annex, twin.id);
    const came = await Promise.all([first.enter('browser'), second.enter('hosted')]);
    expect(came.toSorted()).toEqual(['taken', 'yes']);
    const [inside, outside, there] = came[0] === 'yes' ? [first, second, r.db] : [second, first, annex];
    expect(outside.takenBy()).toBe(there.receptionistId);
    await inside.release();
    expect(await outside.enter('hosted')).toBe('yes');
    // Nothing readable of the link is in the registry.
    const rows = await r.registry.all('select * from meeting_way_rooms join meeting_ways_live using (holder)');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/zoom|00000000000|MARKER/);
  });

  it("a person's no counts for every entry of that room at that time, not for next week's", async () => {
    const r = await rig();
    const annex = await r.another('annex');
    const put = async (file: ReceptionistStore, uid: string, change: Partial<MeetingOccurrence> = {}) =>
      (await createMeetingStore(file, () => NOON).put(occurrence({ eventUid: `${uid}@example.com`, ...change }), hold))
        .id;
    const twin = await put(r.db, 'twin');
    const theirs = await put(annex, 'theirs');
    const late = await put(r.db, 'late', { originalStart: at(55), startsAt: at(55), endsAt: at(90) });
    const after = await put(r.db, 'after', { originalStart: at(60), startsAt: at(60), endsAt: at(90) });
    const week = 7 * 24 * 60;
    const next = await put(r.db, 'next', {
      originalStart: at(week + 30),
      startsAt: at(week + 30),
      endsAt: at(week + 60),
    });
    const byHand = await put(r.db, 'by-hand', { origin: 'operator' });
    await objectTo(r.db, r.id, 'refused', NOON + 31 * MINUTE);

    for (const [file, id] of [
      [r.db, twin],
      [annex, theirs],
      [r.db, late],
    ] as const)
      expect(await r.holder(file, id).enter('browser')).toBe('no');
    for (const id of [after, next, byHand]) {
      const free = r.holder(r.db, id);
      expect(await free.enter('browser')).toBe('yes');
      await free.release();
    }
  });

  it('one that goes on listening after its meeting is over keeps the room, and so does one that starts then', async () => {
    const r = await rig();
    const again = await r.store.put(occurrence({ eventUid: 'again@example.com' }), hold);
    for (const early of [true, false]) {
      const listening = r.holder(r.db);
      if (early) expect(await listening.enter('this_computer')).toBe('yes');
      // Over: its link is gone.
      await r.db.run('delete from meeting_targets where meeting_id = ?', [r.id]);
      if (!early) expect(await listening.enter('this_computer')).toBe('yes');
      expect(await r.holder(r.other, again.id).enter('hosted')).toBe('taken');
      await listening.release();
    }
  });
});
