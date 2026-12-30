// PANT-4301: asked to leave, it says goodbye and goes a few seconds later. What the room says in between is neither
// written down nor recorded: the sound goes on as silence, so its times stay right, and comes back with a "wait".
import { afterEach, expect, it, vi } from 'vitest';
import type * as SoundFile from '../../src/recording/sound-file.js';
import { invite } from '../support/calendar-double.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

const written = vi.hoisted((): number[] => []);
vi.mock('../../src/recording/sound-file.js', async (load) => {
  const real = await load<typeof SoundFile>();
  return {
    ...real,
    openSoundTrack: async (options: Parameters<typeof real.openSoundTrack>[0]) => {
      const track = await real.openSoundTrack(options);
      return {
        ...track,
        push: (...args: Parameters<typeof track.push>) => {
          written.push(args[1][0] ?? 0);
          track.push(...args);
        },
      };
    },
  };
});

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  written.length = 0;
});

it('after its goodbye nothing more is recorded, and a "wait" brings the sound back', async () => {
  const home = await calendarHome({ linkSound: true });
  h = home;
  await home.set('meetings.stance', 'meeting');
  await home.set('meetings.record_audio', 'true');
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(() => home.link.heard).toBeDefined();
  await home.quiet();
  /** What is written of `ms` of a loud room: its loudest and its quietest piece. */
  const room = (ms: number) => {
    const from = written.length;
    for (let i = 0; i < ms / 200; i += 1) {
      home.clock.elapse(200);
      home.link.heard?.(new Int16Array(4_800).fill(900), home.clock.now());
    }
    return written.slice(from);
  };
  const asked = async () => {
    home.media().hear('Example Studio, please leave the meeting.', 'Avery Example');
    await expect.poll(() => home.media().spoken.at(-1)).toMatch(/leaving the meeting now/);
    await home.quiet();
  };
  expect(new Set(room(2_000))).toEqual(new Set([900]));

  await asked();
  const leaving = room(4_600);
  // Its own goodbye is still in the sound; after it there is silence, and no gap.
  expect(leaving[0]).toBe(900);
  expect(leaving.at(-1)).toBe(0);
  expect(leaving).toHaveLength(23);

  home.media().hear('Wait, one more thing.', 'Avery Example');
  await expect.poll(() => home.media().spoken.at(-1)).toMatch(/still here/);
  await home.quiet();
  expect(new Set(room(1_000))).toEqual(new Set([900]));
});
