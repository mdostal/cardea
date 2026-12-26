// s24-own-notes, S24.21 (D58, proposed D120): an own note is inside text. Every note is registered with the call's
// wall the outside step checks against, so an outside input that carries a run of its words, which nobody in the
// call said, is refused: with the real operation, screen room and event bus, and in the running meeting service.
// Invented meetings and notes only.
import { afterEach, describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import type { ScreenNoteEvent } from '../../src/events/types.js';
import { createCallWall } from '../../src/meetings/companion/wall.js';
import { ownNotesToWall } from '../../src/screen/notes-wall.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { fakeModel } from '../companion/rig.js';
import { LINK, type MeetingsHome, meetingsHome, OTHER_SLUG, person } from '../operations/meetings-home.js';
import { slug as toSlug } from '../store/fixtures.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';

const NOTE = 'the budget is twelve thousand for the pilot';
const CARRIED = 'budget is twelve thousand for';
const clean = { transcript: [], knowledge: [], ask_about: [], own_lines: [] };

let h: MeetingsHome | undefined;
let release: (() => Promise<void>) | undefined;
afterEach(async () => {
  await release?.();
  release = undefined;
  await h?.close();
  h = undefined;
});

async function rig() {
  h = await meetingsHome();
  const id = await h.hold({ title: 'Pilot planning' });
  const bus = createEventBus({ clock: { now: () => Date.now() } });
  const room = createScreenRoom(bus);
  h.services.screen = async (_home, slug) => room.access(slug);
  room.watch(SLUG);
  const wall = createCallWall();
  const file = await openReceptionistFile(h.home, toSlug(SLUG));
  const stop = await ownNotesToWall({ bus, store: file.store }, SLUG, id, wall);
  release = async () => {
    stop();
    await file.close();
  };
  return { h, id, bus, room, wall };
}

describe('own notes and the call wall (S24.21)', () => {
  it('registers the note before it is published, and refuses an outside input that carries its words', async () => {
    const t = await rig();
    // At the moment a screen hears the note, the wall already knows it.
    const atPublish: (string | undefined)[] = [];
    const heard: ScreenNoteEvent[] = [];
    t.bus.subscribeScreen({ scopeId: SLUG }, (event) => {
      if (event.type !== 'screen.note') return;
      heard.push(event);
      atPublish.push(t.wall.check({ ...clean, knowledge: [CARRIED] }));
    });

    const added = await t.h.api('screen.note.add', { slug: SLUG, id: t.id, text: NOTE });
    expect(added.status).toBe(200);
    expect(added.body.data).toMatchObject({ live: true, note: { pinned: false } });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ type: 'screen.note', audience: 'operator_only', meetingId: t.id });
    expect(atPublish).toEqual(['knowledge']);

    // Each part of the outside input is checked; a clean input passes.
    expect(t.wall.check({ ...clean, transcript: [`Someone asked whether the ${CARRIED} the pilot`] })).toBe(
      'transcript',
    );
    expect(t.wall.check({ ...clean, ask_about: [CARRIED] })).toBe('ask_about');
    expect(t.wall.check({ ...clean, transcript: ['We should meet again next week about the dates.'] })).toBeUndefined();
    t.room.close();
  });

  it('an edited note is registered too; the old words stay registered', async () => {
    const t = await rig();
    const added = await t.h.api('screen.note.add', { slug: SLUG, id: t.id, text: 'Call the supplier about oak' });
    const note = added.body.data.note.id as string;
    await t.h.api('screen.note.edit', { slug: SLUG, id: t.id, note, text: NOTE });
    expect(t.wall.check({ ...clean, own_lines: [CARRIED] })).toBe('own_lines');
    expect(t.wall.check({ ...clean, own_lines: ['Call the supplier about oak'] })).toBe('own_lines');
    t.room.close();
  });

  it('words somebody in the call did say are not refused for being in a note', async () => {
    const t = await rig();
    t.wall.heard(`So ${NOTE}, as we said.`);
    await t.h.api('screen.note.add', { slug: SLUG, id: t.id, text: NOTE });
    expect(t.wall.check({ ...clean, transcript: [CARRIED] })).toBeUndefined();
    t.room.close();
  });

  it('works whatever the gate says: with no service running the note is kept, just not sent live', async () => {
    h = await meetingsHome();
    const id = await h.hold({ title: 'Pilot planning' });
    const run = await h.run(['screen', 'note', 'add', SLUG, id, NOTE, '--json']);
    expect(run.err).toBe('');
    expect(JSON.parse(run.out)).toMatchObject({ live: false, note: { text: NOTE, pinned: false } });
    const shown = await h.api('screen.show', { slug: SLUG, id });
    expect(shown.body.data.own_notes).toHaveLength(1);
    expect(JSON.stringify(shown.body.data)).not.toContain('twelve');
    expect(shown.body.untrusted['own_notes[0].text']).toMatchObject({ text: NOTE, source: 'operator' });
  });
});

it('the running outside step refuses a note kept before it sat in and one typed during the call', async () => {
  h = await meetingsHome();
  await h.addJoiner();
  await h.must(['assistants', 'set', 'bo', '--name', 'Bo'], person);
  await h.must(['roles', 'assign', OTHER_SLUG, '--audience', 'inside', '--default', 'bo'], person);
  await h.must(['settings', 'set', SLUG, 'meetings.companion.room_voice', 'auto'], person);
  const home = h;
  const service = await home.start();
  const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
  const meeting = { slug: SLUG, id: joined.body.data.id as string };
  await expect.poll(() => home.states()).toEqual([['in_meeting', null]]);
  const media = home.link.media[0] as ScriptedTextMedia;
  const kept = await service.call('screen.note.add', { ...meeting, text: NOTE });
  expect(kept.status, JSON.stringify(kept.body)).toBe(200);
  await service.confirmed('meetings.companion', { ...meeting, companion: 'on' });
  await service.call('meetings.leave', { ...meeting, handed_over: true });
  const spoken = media.spoken.length;
  const model = fakeModel(() => ({ notes: [] }));
  home.script(model);

  const refused = async () => (await home.audit()).filter((row) => row.reason === 'companion_wall_refused').length;
  await service.confirmed('meetings.companion.reply.ask', { ...meeting, topic: CARRIED });
  media.hear('We can move to the next item.', 'Guest One');
  await expect.poll(refused, { timeout: 8000 }).toBe(1);

  const typed = 'their backup supplier wants a copper deposit first';
  await service.call('screen.note.add', { ...meeting, text: typed });
  await service.confirmed('meetings.companion.reply.ask', { ...meeting, topic: typed });
  media.hear('And the one after that.', 'Guest One');
  await expect.poll(refused, { timeout: 8000 }).toBeGreaterThan(1);
  expect(media.spoken.slice(spoken)).toEqual([]);
}, 40000);
