// J3.133: each date of a series is one row with its own state and its own approval.
import { describe, expect, it } from 'vitest';
import { allowLastCall } from '../../src/meetings/phone-line.js';
import type { PolicyDecision } from '../../src/meetings/policy.js';
import type { MeetingOccurrence } from '../../src/meetings/store.js';
import { at, hold, join, meetingStore, occurrence } from './store-rig.js';

const DAY = 24 * 60;
const day = (n: number, change: Partial<MeetingOccurrence> = {}) =>
  occurrence({
    originalStart: at(30 + n * DAY),
    startsAt: at(30 + n * DAY),
    endsAt: at(60 + n * DAY),
    ...change,
  });
const cancelled = (): PolicyDecision => ({ act: 'skip', reason: 'cancelled' });

describe('occurrences (J3.133)', () => {
  it('one row and one approval per occurrence', async () => {
    const { db, store } = await meetingStore();
    const series: [MeetingOccurrence, () => PolicyDecision][] = [
      [day(0), hold],
      // Moved by two hours: the occurrence is still named by the start it was first given.
      [day(1, { sequence: 1, startsAt: at(150 + DAY), endsAt: at(180 + DAY) }), hold],
      [day(2, { sequence: 1 }), cancelled],
      [day(3), hold],
    ];
    const ids: string[] = [];
    for (const [one, decide] of series) ids.push((await store.put(one, decide)).id);
    const first = await Promise.all(ids.map((id) => store.get(id)));
    // Stored again, with the times written another way.
    for (const [one, decide] of series) {
      const again = { ...one, originalStart: one.originalStart.replace('.000Z', '+00:00') };
      expect(ids).toContain((await store.put(again, decide)).id);
    }
    expect(await db.get('select count(*) as n from meetings')).toEqual({ n: 4 });
    expect(await Promise.all(ids.map((id) => store.get(id)))).toEqual(first);
    expect(first.map((row) => row?.state)).toEqual(['held', 'held', 'cancelled', 'held']);
    expect(first.map((row) => row?.startsAt)).toEqual(series.map(([one]) => one.startsAt));
    for (const id of ids) expect(await store.history(id)).toHaveLength(1);

    await store.move(ids[0] as string, 'scheduled', { reason: 'operator' });
    const after = await Promise.all(ids.map((id) => store.get(id)));
    expect(after.map((row) => row?.state)).toEqual(['scheduled', 'held', 'cancelled', 'held']);
  });

  it('the last call was allowed for one time and one number: moved, it is asked for again (PANT-4256)', async () => {
    const { db, store } = await meetingStore();
    const number = (e164: string) => ({ dialIn: { e164, digits: '0000000000#' } });
    const row = () => db.get('select last_call_at, told_at from meeting_phone');
    const facts = { target: number('+16465550142') };
    const { id } = await store.put(occurrence(facts), join);
    const allow = async () => {
      await allowLastCall(db, id, Date.parse(at(0)));
      await db.run('update meeting_phone set told_at = ?', [at(0)]);
    };
    await allow();
    await store.put(occurrence({ ...facts, sequence: 1, title: 'Renamed' }), join);
    expect(await row()).toMatchObject({ last_call_at: at(0) });
    await store.put(occurrence({ ...facts, sequence: 2, startsAt: at(45) }), join);
    expect(await row()).toBeUndefined();
    await allow();
    await store.put(occurrence({ target: number('+16465550143'), sequence: 3, startsAt: at(45) }), join);
    expect(await row()).toBeUndefined();
  });

  it('an approval lasts as long as what was approved', async () => {
    const { store } = await meetingStore();
    const { id } = await store.put(occurrence(), hold);
    await store.move(id, 'scheduled', { reason: 'operator' });
    // The same invitation with another title: still approved, and the title is the new one.
    expect(await store.put(occurrence({ sequence: 1, title: 'Renamed' }), hold)).toEqual({ id, state: 'scheduled' });
    expect(await store.get(id)).toMatchObject({ title: 'Renamed', reason: 'operator' });

    for (const change of [
      { startsAt: at(45) },
      { organiser: 'other@example.com' },
      { target: { link: 'https://example.zoom.us/j/11111111111' } },
    ]) {
      const { id: one } = await store.put(occurrence({ eventUid: `${Object.keys(change)}@example.com` }), hold);
      await store.move(one, 'scheduled', { reason: 'operator' });
      const changed = occurrence({ eventUid: `${Object.keys(change)}@example.com`, sequence: 1, ...change });
      expect(await store.put(changed, hold)).toEqual({ id: one, state: 'held' });
      // An older copy of the invitation changes nothing.
      await store.put(occurrence({ eventUid: `${Object.keys(change)}@example.com`, sequence: 0 }), join);
      expect(await store.get(one)).toMatchObject({ state: 'held', sequence: 1 });
    }
  });

  it('what was declined, joined or is over is not opened again by the calendar', async () => {
    const { store } = await meetingStore();
    const { id } = await store.put(occurrence(), hold);
    await store.move(id, 'declined', { reason: 'operator' });
    expect(await store.put(occurrence({ sequence: 4, startsAt: at(40) }), join)).toEqual({ id, state: 'declined' });
    expect(await store.target(id)).toBeUndefined();
    expect(await store.get(id)).toMatchObject({ startsAt: at(30) });
  });

  it('the day counts what was joined and what will be, never the meeting itself', async () => {
    const { store } = await meetingStore();
    const { id } = await store.put(occurrence(), join);
    const { id: other } = await store.put(
      occurrence({ eventUid: 'event-0002@example.com', startsAt: at(90), endsAt: at(120) }),
      join,
    );
    await store.put(occurrence({ eventUid: 'event-0003@example.com' }), hold);
    await store.put(occurrence({ eventUid: 'event-0004@example.com', startsAt: at(3 * DAY) }), join);
    expect((await store.day({ id, startsAt: at(30) })).joins).toBe(1);
    expect((await store.day({ startsAt: at(30) })).joins).toBe(2);
    // One that was joined and has ended still counts, and no longer fills the time.
    await store.move(other, 'joining', {});
    await store.move(other, 'ended', { reason: 'outcome' });
    const day = await store.day({ id, startsAt: at(30) });
    expect(day.joins).toBe(1);
    expect(day.taken.some((one) => one.startsAt === Date.parse(at(90)))).toBe(false);
  });
});
