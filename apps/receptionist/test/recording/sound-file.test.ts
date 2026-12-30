// PANT-4250 (s42-sound): the sound of a meeting as a file. A place in it is a time, two sources are one track, a
// service that is killed leaves all but the last seconds, and the same file is gone on with.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, truncateSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSoundTrack, SOUND_BYTES_PER_HOUR, SOUND_RATE } from '../../src/recording/sound-file.js';
import { meetingClock } from '../meetings/rig.js';

const FRAME_BYTES = 144;
const FRAME_MS = 24;
const BEGAN = Date.parse('2026-03-02T10:00:00Z');

const tone = (ms: number, hz = 440) =>
  Int16Array.from({ length: (ms * SOUND_RATE) / 1000 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / SOUND_RATE)),
  );
const newFile = () => join(mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'cardea-sound-')), 'rec', 'one.mp3');

/** How long the file plays, after a look that it is whole frames of the one rate and nothing else. */
function playsMs(path: string): number {
  const bytes = readFileSync(path);
  expect(bytes.length % FRAME_BYTES).toBe(0);
  for (let at = 0; at < bytes.length; at += FRAME_BYTES) expect(bytes.readUInt16BE(at)).toBe(bytes.readUInt16BE(0));
  return (bytes.length / FRAME_BYTES) * FRAME_MS;
}

async function rig(path = newFile(), clock = meetingClock(BEGAN)) {
  const track = await openSoundTrack({ path, beganAtMs: BEGAN, clock, silentMs: 15_000 });
  /** A source is heard for so long, a tenth of a second at a time. */
  const hear = (ms: number, ...sources: string[]) => {
    for (let done = 0; done < ms; done += 100) {
      clock.elapse(100);
      for (const source of sources) track.push(source, tone(100), clock.now());
    }
  };
  return { path, clock, track, hear };
}

describe('the sound of a meeting as a file (PANT-4250)', () => {
  it('two sources are one track, as long as the meeting was', async () => {
    const { path, track, hear } = await rig();
    hear(20_000, 'room', 'mic');
    track.stop();
    expect(playsMs(path)).toBeGreaterThanOrEqual(20_000);
    expect(playsMs(path)).toBeLessThan(20_200);
    expect(SOUND_BYTES_PER_HOUR).toBe(21_600_000);
  });

  it('where nothing is given there is silence, so a later line is at its own time', async () => {
    const { path, clock, track, hear } = await rig();
    hear(2_000, 'room');
    clock.elapse(10_000);
    hear(2_000, 'room');
    track.stop();
    expect(playsMs(path)).toBeGreaterThanOrEqual(14_000);
    expect(playsMs(path)).toBeLessThan(14_200);
  });

  it('killed: all but the last ten seconds is there, and the same file is gone on with', async () => {
    const first = await rig();
    first.hear(60_000, 'room');
    // Nobody stops it: this is what is on the disk at that moment, with a frame cut in two.
    const left = readFileSync(first.path).length;
    expect((left / FRAME_BYTES) * FRAME_MS).toBeGreaterThan(50_000);
    const path = newFile();
    mkdirSync(dirname(path));
    copyFileSync(first.path, path);
    truncateSync(path, left - 50);
    first.track.stop();

    first.clock.elapse(30_000);
    const again = await rig(path, first.clock);
    again.hear(5_000, 'room');
    again.track.stop();
    expect(playsMs(path)).toBeGreaterThanOrEqual(95_000);
    expect(playsMs(path)).toBeLessThan(95_200);
  });

  it('a source that never pauses and gives nothing any more is gone, since its last sound', async () => {
    const { clock, track, hear } = await rig();
    hear(5_000, 'room');
    expect(track.lostAtMs()).toBeUndefined();
    clock.elapse(20_000);
    expect(track.lostAtMs()).toBe(BEGAN + 5_000);
    track.stop();
    clock.elapse(60_000);
    expect(track.lostAtMs()).toBe(BEGAN + 5_000);
  });

  it('gone on with after a long gap, the silence is written in pieces and other work goes on meanwhile', async () => {
    const first = await rig();
    first.hear(5_000, 'room');
    first.track.stop();
    const clock = meetingClock(BEGAN + 5 * 60_000);
    let others = 0;
    let open = false;
    const other = () => {
      others += 1;
      if (!open) setImmediate(other);
    };
    setImmediate(other);
    const again = await rig(first.path, clock);
    open = true;
    expect(others).toBeGreaterThan(20);
    again.hear(2_000, 'room');
    again.track.stop();
    expect(playsMs(first.path)).toBeGreaterThanOrEqual(302_000);
    expect(playsMs(first.path)).toBeLessThan(302_300);
  });
});
