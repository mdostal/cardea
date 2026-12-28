// PANT-3660: a meeting joined by hand only to take notes (`cardea meetings join --notes`, `meetings.join` with
// `notes`). The people there hear who it is and that it takes notes, and nothing else; a setup interview asks
// questions, so it cannot also just take notes.
import { afterEach, describe, expect, it } from 'vitest';
import { LINK, type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';
import { talk } from './behaviour-rig.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('joining a meeting only to take notes (PANT-3660)', () => {
  it('opens with who it is and its notes, and answers only its name', async () => {
    h = await meetingsHome();
    h.script([talk('Yes, I am taking notes.')]);
    const service = await h.start();
    await h.addJoiner();
    const both = await service.confirmed('meetings.join', {
      slug: SLUG,
      way_in: LINK,
      intake: 'garden-team',
      notes: true,
    });
    expect(both.status).toBe(400);
    expect(JSON.stringify(both.body)).toContain('cannot also just take notes');

    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK, notes: true });
    expect(joined.status).toBe(200);
    await expect.poll(() => h?.link.media.length).toBe(1);
    const room = h.link.media[0] as ScriptedTextMedia;
    await expect.poll(() => room.spoken.length).toBeGreaterThan(0);
    const [opening] = room.spoken;
    expect(opening).toContain('I take notes.');
    expect(opening).toContain('"stop recording"');
    expect(opening).not.toMatch(/help/i);

    room.hear('Shall we start with the budget?', 'Sam');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(room.spoken).toEqual([opening]);
  });
});
