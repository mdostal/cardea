// s24-points with s24-own-notes (PANT-3510, PANT-3509): one call wall per meeting, taken from the screen room, holds
// the operator's own notes as well as every screen string; at the spend limit the real own notes (screen.note.*)
// keep working; and a meeting's wall and spend are dropped when the seat leaves it for good. Invented text only.
import { afterEach, describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import type { ScreenNoteEvent } from '../../src/events/types.js';
import { ownNotesToWall } from '../../src/screen/notes-wall.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { slug as toSlug } from '../store/fixtures.js';
import { SLUG } from '../support/fake-providers.js';

const NOTE = 'the budget is twelve thousand for the pilot';
const CARRIED = 'budget is twelve thousand for';
const clean = { transcript: [], knowledge: [], ask_about: [], own_lines: [] };
// 24 cents a call by the internal estimate.
const USAGE = { inputTokens: 200_000, outputTokens: 10_000 };

let h: MeetingsHome | undefined;
let release: (() => Promise<void>) | undefined;
afterEach(async () => {
  await release?.();
  release = undefined;
  await h?.close();
  h = undefined;
});

describe('own notes with the points (S24.20, S24.21, S24.34)', () => {
  it('keeps the real own notes working at the spend limit, on the room wall, shown with the stopped spend', async () => {
    h = await meetingsHome();
    const id = await h.hold({ title: 'Pilot planning' });
    const bus = createEventBus({ clock: { now: () => Date.now() } });
    const room = createScreenRoom(bus);
    h.services.screen = async (_home, slug) => room.access(slug);
    room.watch(SLUG);
    // The one wall for the meeting is the room's; the own notes register on it.
    const wall = room.wall(SLUG, id);
    const file = await openReceptionistFile(h.home, toSlug(SLUG));
    const stop = await ownNotesToWall({ bus, store: file.store }, SLUG, id, wall);
    release = async () => {
      stop();
      await file.close();
    };

    const spend = room.spend(SLUG, id, 40);
    spend.charge('points', USAGE);
    spend.charge('points', USAGE);
    expect(spend.stopped).toBe(true);

    const heard: ScreenNoteEvent[] = [];
    bus.subscribeScreen({ scopeId: SLUG }, (event) => {
      if (event.type === 'screen.note') heard.push(event);
    });
    const added = await h.api('screen.note.add', { slug: SLUG, id, text: NOTE });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.data).toMatchObject({ live: true, note: { pinned: false } });
    const note = added.body.data.note.id as string;
    expect(heard).toHaveLength(1);
    // The same wall the screen steps write through refuses the note's words from outside.
    expect(room.wall(SLUG, id)).toBe(wall);
    expect(wall.check({ ...clean, knowledge: [CARRIED] })).toBe('knowledge');

    expect((await h.api('screen.note.edit', { slug: SLUG, id, note, text: `${NOTE}, signed` })).status).toBe(200);
    expect((await h.api('screen.note.pin', { slug: SLUG, id, note })).status).toBe(200);
    const shown = await h.api('screen.show', { slug: SLUG, id });
    expect(shown.status).toBe(200);
    expect(shown.body.data.own_notes).toHaveLength(1);
    expect(shown.body.data.own_notes[0]).toMatchObject({ pinned: true });
    expect(shown.body.data.spend).toMatchObject({ spent_cents: 48, limit_cents: 40, stopped: true });
    expect((await h.api('screen.note.delete', { slug: SLUG, id, note })).status).toBe(200);
    expect((await h.api('screen.show', { slug: SLUG, id })).body.data.own_notes).toEqual([]);
    room.close();
  });
});

describe('one wall and one spend per meeting, dropped when it ends', () => {
  for (const state of ['left', 'failed', 'cancelled', 'missed'] as const) {
    it(`drops the wall and the spend when the seat is ${state}, and only that meeting's`, () => {
      const bus = createEventBus({ clock: { now: () => Date.now() } });
      const room = createScreenRoom(bus);
      const wall = room.wall(SLUG, 'meeting-a');
      const other = room.wall(SLUG, 'meeting-b');
      const spend = room.spend(SLUG, 'meeting-a', 40);
      spend.charge('points', USAGE);
      wall.register(NOTE);
      expect(room.wall(SLUG, 'meeting-a')).toBe(wall);
      expect(room.spend(SLUG, 'meeting-a', 40)).toBe(spend);

      // Not yet: the seat is still in the meeting.
      bus.publishMeeting({
        scopeId: SLUG,
        meetingId: 'meeting-a',
        type: 'meeting.state',
        data: { state: 'in_meeting' },
      });
      expect(room.wall(SLUG, 'meeting-a')).toBe(wall);

      bus.publishMeeting({ scopeId: SLUG, meetingId: 'meeting-a', type: 'meeting.state', data: { state } });
      const fresh = room.wall(SLUG, 'meeting-a');
      expect(fresh).not.toBe(wall);
      // What was said is gone with it.
      expect(fresh.check({ ...clean, knowledge: [CARRIED] })).toBeUndefined();
      const freshSpend = room.spend(SLUG, 'meeting-a', 40);
      expect(freshSpend).not.toBe(spend);
      expect(freshSpend.spentCents).toBe(0);
      expect(room.wall(SLUG, 'meeting-b')).toBe(other);
      room.close();
    });
  }
});
