// PANT-4311 (s45-order): two ways are never live in one meeting: not of two runs, two processes or two connections to
// the same file, not after a crash, and a recording on this computer counts as one of them. Also what a no ends.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { createMeetingCaptureServices } from '../../src/core/meetings-capture.js';
import { createFakeCaptureSource } from '../../src/meetings/capture/sources.js';
import { createMeetingStore, type MeetingOccurrence } from '../../src/meetings/store.js';
import { heldElsewhere, holdWays, objectionTo, objectTo } from '../../src/meetings/way-claims.js';
import { HOLDER_GONE_MS, RENEW_MS } from '../../src/meetings/ways-live.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup, receptionistDbPath } from '../store/fixtures.js';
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

    // Killed, or this computer slept: one look does not tell, and neither do two at once.
    let awake = 1_000_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => awake);
    onCleanup(() => clock.mockRestore());
    const seen = Date.now() - HOLDER_GONE_MS - 1000;
    await r.elsewhere(seen);
    expect(await r.holder(r.db).enter('hosted')).toBe('unsure');
    awake += RENEW_MS - 1;
    expect(await r.holder(r.db).enter('hosted')).toBe('unsure');
    // It says that it is there after all, and falls silent again: that counts from the start.
    await r.elsewhere(Date.now());
    awake += RENEW_MS;
    expect(await r.holder(r.db).enter('hosted')).toBe('taken');
    await r.elsewhere(seen);
    expect(await heldElsewhere(r.db)).toEqual(new Set([r.id]));
    awake += RENEW_MS;
    expect(await heldElsewhere(r.db)).toEqual(new Set());
    expect(await r.holder(r.db).enter('hosted')).toBe('yes');
    const columns = await r.registry.all<{ name: string }>("select name from pragma_table_info('meeting_ways_live')");
    expect(columns.map(({ name }) => name)).not.toEqual(expect.arrayContaining(['pid']));
  });

  it('one that was taken over for being silent too long hears it, and goes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onCleanup(() => void vi.useRealTimers());
    const r = await rig();
    const lost: boolean[] = [];
    expect(await r.holder(r.db, r.id, { lost: (same) => void lost.push(same) }).enter('browser')).toBe('yes');
    vi.advanceTimersByTime(RENEW_MS);
    await r.db.get('select 1');
    expect(lost).toEqual([]);
    await r.registry.run('delete from meeting_ways_live');
    await r.elsewhere(Date.now());
    vi.advanceTimersByTime(RENEW_MS);
    await expect.poll(() => lost).toEqual([true]);
  });

  it('one that is out holds nothing, though its file could not be opened or a renewal was still waiting', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onCleanup(() => void vi.useRealTimers());
    const r = await rig();
    let broken = false;
    const first = holdWays(r.id, async (run) => {
      if (broken) throw new Error('database is locked');
      return run(r.db);
    });
    expect(await first.enter('browser')).toBe('yes');
    broken = true;
    await expect(first.release()).rejects.toThrow('locked');
    const second = r.holder(r.other);
    expect(await second.enter('browser')).toBe('yes');
    await second.release();

    // A delete that fails once is tried again.
    let tries = 0;
    const third = holdWays(r.id, async (run) => {
      tries += 1;
      if (tries === 2) throw new Error('database is locked');
      return run(r.db);
    });
    expect(await third.enter('browser')).toBe('yes');
    await third.release();
    expect(await r.registry.all('select * from meeting_ways_live')).toEqual([]);

    // A renewal that waited for the file while it left takes nothing back.
    let go = () => {};
    let waits: Promise<void> | undefined;
    let renewed: Promise<unknown> | undefined;
    const slow = holdWays(r.id, (run) => {
      if (waits === undefined) return run(r.db);
      const until = waits;
      waits = undefined;
      renewed = until.then(() => run(r.db));
      return renewed;
    });
    expect(await slow.enter('browser')).toBe('yes');
    waits = new Promise((resolve) => (go = resolve));
    vi.advanceTimersByTime(RENEW_MS);
    await slow.release();
    go();
    await renewed;
    expect(await r.registry.all('select * from meeting_ways_live')).toEqual([]);
    expect(await r.holder(r.other).enter('hosted')).toBe('yes');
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
      expect(await r.holder(file, id).enter('browser')).toBe('kept_out');
    for (const id of [after, next, byHand]) {
      const free = r.holder(r.db, id);
      expect(await free.enter('browser')).toBe('yes');
      await free.release();
    }
  });

  it('a no ends with its meeting: not with how long it might have stayed, nor with when it was told', async () => {
    let now = NOON;
    const { db, another } = await meetingStore(() => now);
    const store = createMeetingStore(db, () => now);
    const put = (uid: string, change: Partial<MeetingOccurrence>) =>
      store.put(occurrence({ eventUid: `${uid}@example.com`, ...change }), hold);
    const time = (from: number, to: number) => ({ originalStart: at(from), startsAt: at(from), endsAt: at(to) });
    const enter = async (id: string) => {
      const one = holdWays(id, (run) => run(db));
      const may = await one.enter('browser');
      await one.release();
      return may;
    };
    // Joined by hand for up to four hours; somebody says "stop recording", and it leaves after a minute.
    const byHand = await put('by-hand', { origin: 'operator', ...time(0, 240) });
    await store.move(byHand.id, 'scheduled', { reason: 'operator' });
    await store.move(byHand.id, 'joining', {});
    await store.move(byHand.id, 'in_meeting', {});
    await objectTo(db, byHand.id, 'stop_recording', NOON);
    now = NOON + MINUTE;
    await store.move(byHand.id, 'ended', { reason: 'operator' });
    expect(await enter((await put('later', time(45, 75))).id)).toBe('yes');
    expect(await enter((await put('same-time', time(0, 30))).id)).toBe('kept_out');

    // Back to back on one standing link: the first is left two seconds into the second.
    const first = await put('first', time(120, 150));
    await store.move(first.id, 'scheduled', { reason: 'operator' });
    await store.move(first.id, 'joining', {});
    await store.move(first.id, 'in_meeting', {});
    await objectTo(db, first.id, 'stop_recording', NOON + 130 * MINUTE);
    now = NOON + 150 * MINUTE + 2_137;
    await store.move(first.id, 'ended', { reason: 'scheduled_end' });
    expect(await enter((await put('second', time(150, 180))).id)).toBe('yes');
    expect(await enter((await put('beside-it', time(149, 180))).id)).toBe('kept_out');

    // The same when the first was joined by hand: it makes room only once the second has begun.
    const mine = await put('mine', { origin: 'operator', ...time(200, 440) });
    await store.move(mine.id, 'scheduled', { reason: 'operator' });
    await store.move(mine.id, 'joining', {});
    await store.move(mine.id, 'in_meeting', {});
    await objectTo(db, mine.id, 'stop_recording', NOON + 210 * MINUTE);
    now = NOON + 230 * MINUTE + 2_137;
    await store.move(mine.id, 'ended', { reason: 'scheduled_end' });
    expect(await enter((await put('after-mine', time(230, 260))).id)).toBe('yes');
    expect(await enter((await put('during-mine', time(229, 260))).id)).toBe('kept_out');

    // The notetaker's removal is told a week later.
    const week = 7 * 24 * 60;
    const old = await put('old', time(300, 330));
    await objectTo(db, old.id, 'notetaker', NOON + (week + 310) * MINUTE);
    expect(await enter((await put('this-week', time(week + 300, week + 330))).id)).toBe('yes');

    // One that could not be read is said, and keeps nobody out.
    const annex = await another('annex');
    const unread: string[] = [];
    const free = await put('free', time(600, 630));
    writeFileSync(receptionistDbPath(annex.install?.home as HomePath, 'annex'), 'no database');
    const one = holdWays(free.id, (run) => run(db), { unread: (slug) => void unread.push(slug) });
    onCleanup(() => one.release());
    expect(await one.enter('browser')).toBe('yes');
    expect(unread).toEqual(['annex']);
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
