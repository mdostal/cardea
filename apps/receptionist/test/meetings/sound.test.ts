// PANT-4250 (s42-sound): the sound of a meeting Cardea joined. It is kept only when somebody said so, everybody is
// told, it does not depend on how the meeting is heard, a killed service leaves it, and "stop recording" deletes it.
// Scripted joiner, invented names, no network.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { invite } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { kill } from './kill.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function inMeeting(settings: Readonly<Record<string, string>> = {}): Promise<CalendarHome> {
  const home = await calendarHome({ linkSound: true });
  h = home;
  for (const [key, value] of Object.entries({ 'meetings.stance': 'notes', ...settings })) await home.set(key, value);
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
  await home.quiet();
  return home;
}

const ON = { 'meetings.record_audio': 'true' };

/** The room is heard for so many seconds. */
async function sound(home: CalendarHome, seconds: number): Promise<void> {
  for (let i = 0; i < seconds * 5; i += 1) {
    home.clock.elapse(200);
    home.link.heard?.(new Int16Array(4_800).fill(900), home.clock.now());
  }
  await home.quiet();
}

const folder = (home: CalendarHome) => join(home.home, 'receptionists', SLUG, 'recordings');
const files = (home: CalendarHome) =>
  existsSync(folder(home)) ? readdirSync(folder(home)).filter((name) => name.endsWith('.mp3')) : [];

const calls = (home: CalendarHome) =>
  home.withStore((_meetings, store) =>
    store.all<Record<string, string | number | null>>(
      'select audio_recording_id, audio_lead_ms, audio_end_ms, recording_state from calls order by rowid',
    ),
  );
const lines = (home: CalendarHome) =>
  home.withStore((_meetings, store) =>
    store.all<{ text: string; at_ms: number }>("select text, at_ms from call_turns where role = 'party' order by idx"),
  );

async function over(home: CalendarHome) {
  home.media().signal('ended');
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('ended');
  await home.quiet();
}

describe('the sound of a meeting (PANT-4250)', () => {
  it('nobody answered: none is kept, the way in is not asked for it, and the opening says notes only', async () => {
    const home = await inMeeting();
    expect(home.link.keepsSound).toBe(false);
    expect(home.media().spoken[0]).not.toMatch(/audio/i);
    await sound(home, 5);
    await over(home);
    expect(files(home)).toEqual([]);
    expect(await calls(home)).toEqual([expect.objectContaining({ audio_recording_id: null })]);
  });

  it('on: everybody is told, it runs from then on, and the call has it with the time it began', async () => {
    const home = await inMeeting(ON);
    expect(home.link.keepsSound).toBe(true);
    expect(home.media().spoken[0]).toContain('The audio of this meeting is being recorded');
    // It runs before anybody has said a word, and the meeting is heard by its captions all the while.
    await expect.poll(() => home.link.heard).toBeDefined();
    await sound(home, 20);
    home.media().hear('The example plan is ready.', 'Avery Example');
    await home.quiet();
    await over(home);
    expect(home.link.heard).toBeUndefined();
    const [file] = files(home);
    const [call] = await calls(home);
    expect(`${call?.audio_recording_id}.mp3`).toBe(file);
    expect(call).toMatchObject({ audio_end_ms: null, recording_state: 'on' });
    expect(statSync(join(folder(home), file as string)).size).toBeGreaterThan(19 * 6_000);
    // The line is where it was said in the sound.
    const [line] = await lines(home);
    const place = (line?.at_ms as number) - (call?.audio_lead_ms as number);
    expect(place).toBeGreaterThanOrEqual(19_000);
    expect(place).toBeLessThan(22_000);
  });

  it('killed: what was recorded is the sound of the call after the next start', async () => {
    const home = await inMeeting({ ...ON, 'meetings.rejoin_seconds': '0' });
    await sound(home, 60);
    home.media().hear('The example plan is ready.', 'Avery Example');
    await home.quiet();
    await kill(home);
    await home.open();
    const [file] = files(home);
    expect(await calls(home)).toEqual([
      expect.objectContaining({ audio_recording_id: file?.replace('.mp3', ''), recording_state: 'on' }),
    ]);
    expect(statSync(join(folder(home), file as string)).size).toBeGreaterThan(50 * 6_000);
  });

  it('killed and back in: one file for the one meeting', async () => {
    const home = await inMeeting(ON);
    await sound(home, 20);
    await kill(home);
    home.clock.elapse(MINUTE);
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(() => home.link.heard).toBeDefined();
    await sound(home, 20);
    await over(home);
    const all = files(home);
    expect(all).toHaveLength(1);
    expect(await calls(home)).toEqual([
      expect.objectContaining({ audio_recording_id: all[0]?.replace('.mp3', ''), audio_end_ms: null }),
    ]);
    expect(statSync(join(folder(home), all[0] as string)).size).toBeGreaterThan(99 * 6_000);
  });

  it('"stop recording": it stops, the sound is deleted, the words so far stay, and it does not start again', async () => {
    const home = await inMeeting(ON);
    await sound(home, 20);
    home.media().hear('The example plan is ready.', 'Avery Example');
    await home.quiet();
    expect(files(home)).toHaveLength(1);
    home.media().hear('Please stop recording.', 'Avery Example');
    await home.quiet();
    await expect.poll(() => files(home)).toEqual([]);
    expect(home.link.heard).toBeUndefined();
    await sound(home, 5);
    home.media().hear('This is not for the record.', 'Avery Example');
    await over(home);
    expect(files(home)).toEqual([]);
    expect(await calls(home)).toEqual([
      expect.objectContaining({ audio_recording_id: null, recording_state: 'stopped' }),
    ]);
    expect((await lines(home)).map(({ text }) => text)).toEqual([
      'The example plan is ready.',
      'Please stop recording.',
    ]);
  });

  it('the sound breaks off while the words go on: the call says since when', async () => {
    const home = await inMeeting(ON);
    await sound(home, 20);
    home.clock.elapse(MINUTE / 2);
    home.media().hear('The example plan is ready.', 'Avery Example');
    await home.quiet();
    await over(home);
    const [call] = await calls(home);
    const ended = (call?.audio_end_ms as number) - (call?.audio_lead_ms as number);
    expect(ended).toBeGreaterThanOrEqual(19_000);
    expect(ended).toBeLessThan(21_000);
  });

  it('back after a kill, "stop recording" before the sound has begun again deletes what was recorded before', async () => {
    const home = await inMeeting(ON);
    await sound(home, 20);
    await kill(home);
    // The page gives no sound this time: this part of the meeting has none of its own to delete.
    home.link.soundFails = true;
    await home.open();
    await expect.poll(() => home.link.joinCalls).toBe(2);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await home.quiet();
    expect(files(home)).toHaveLength(1);
    home.media().hear('Please stop recording.', 'Avery Example');
    await home.quiet();
    await expect.poll(() => files(home)).toEqual([]);
    await over(home);
    expect(await calls(home)).toEqual([
      expect.objectContaining({ audio_recording_id: null, recording_state: 'stopped' }),
    ]);
  });
});
