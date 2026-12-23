import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import {
  addRoomSoundClip,
  clipFileName,
  clipsOfKind,
  listRoomSoundClips,
  openRoomSound,
  operatorClipsDir,
  ROOM_SOUND_CLIP_LIMITS,
  shippedClipPath,
  shippedClipsDir,
} from '../../src/room-sound/clips.js';
import { pickRoomSoundKind, ROOM_SOUND_DEFAULTS, ROOM_SOUND_KINDS } from '../../src/room-sound/kinds.js';
import { readWav, rmsDbfs, writeWav } from '../../src/room-sound/pcm.js';

let home: HomePath;
let scratch: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cardea-room-home-')) as HomePath;
  scratch = mkdtempSync(join(tmpdir(), 'cardea-room-src-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

/** A WAV of a steady tone, written to the scratch folder. */
function tone(name: string, seconds: number, amplitude = 4000, sampleRate = 16000): string {
  const samples = new Int16Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
  }
  const path = join(scratch, name);
  writeFileSync(path, writeWav(samples, sampleRate));
  return path;
}

describe('the clips shipped with Cardea', () => {
  it.each(ROOM_SOUND_KINDS)('%s is a short, small, audible 16-bit WAV', (kind) => {
    const path = shippedClipPath(kind);
    expect(statSync(path).size).toBeLessThan(256 * 1024);
    const audio = readWav(readFileSync(path));
    const seconds = audio.samples.length / audio.sampleRate;
    expect(seconds).toBeGreaterThanOrEqual(ROOM_SOUND_CLIP_LIMITS.minSeconds);
    expect(seconds).toBeLessThanOrEqual(10);
    expect(rmsDbfs(audio.samples)).toBeGreaterThan(-40);
    expect(rmsDbfs(audio.samples)).toBeLessThan(-20);
  });

  it('have a NOTICE next to them naming every file, its source and its licence', () => {
    const notice = readFileSync(join(shippedClipsDir(), 'NOTICE'), 'utf8');
    for (const kind of ROOM_SOUND_KINDS) expect(notice).toContain(`${kind}.wav`);
    expect(notice).toMatch(/^Source$/m);
    expect(notice).toMatch(/^Licence$/m);
    expect(notice).toContain('MIT');
  });

  it('are what a fresh install lists and plays', () => {
    const listed = listRoomSoundClips(home);
    expect(listed.map((clip) => clip.kind)).toEqual([...ROOM_SOUND_KINDS]);
    expect(listed.every((clip) => clip.source === 'shipped')).toBe(true);
  });
});

describe('an operator adding a clip', () => {
  it('stores it in the install, private, and that kind then plays it instead of the shipped one', () => {
    const added = addRoomSoundClip(home, 'home', tone('My Fan (take 2).WAV', 3));
    expect(added).toMatchObject({ ok: true, seconds: 3, replaced: false });
    if (!added.ok) return;
    expect(added.clip).toMatchObject({ kind: 'home', name: 'my-fan-take-2.wav', source: 'operator' });
    expect(added.clip.path.startsWith(operatorClipsDir(home, 'home'))).toBe(true);
    expect(statSync(added.clip.path).mode & 0o777).toBe(0o600);
    expect(statSync(operatorClipsDir(home, 'home')).mode & 0o777).toBe(0o700);
    expect(clipsOfKind(home, 'home').map((clip) => clip.source)).toEqual(['operator']);
    expect(clipsOfKind(home, 'office').map((clip) => clip.source)).toEqual(['shipped']);
    expect(listRoomSoundClips(home).filter((clip) => clip.kind === 'home')).toHaveLength(2);
  });

  it('replaces a clip of the same name', () => {
    expect(addRoomSoundClip(home, 'music', tone('quiet.wav', 3))).toMatchObject({ ok: true, replaced: false });
    expect(addRoomSoundClip(home, 'music', tone('quiet.wav', 4))).toMatchObject({
      ok: true,
      replaced: true,
      seconds: 4,
    });
    expect(clipsOfKind(home, 'music')).toHaveLength(1);
  });

  it('refuses what the mixer cannot play, and says why', () => {
    const text = join(scratch, 'notes.wav');
    writeFileSync(text, 'this is not audio');
    const reason = (file: string) => {
      const result = addRoomSoundClip(home, 'home', file);
      return result.ok ? 'accepted' : result.reason;
    };
    expect(reason(join(scratch, 'missing.wav'))).toMatch(/could not be read/);
    expect(reason(scratch)).toMatch(/not a file/);
    expect(reason(text)).toMatch(/not a WAV file/);
    expect(reason(tone('short.wav', 1))).toMatch(/2 to 60 seconds/);
    expect(reason(tone('long.wav', 61, 4000, 8000))).toMatch(/2 to 60 seconds/);
    expect(reason(tone('silent.wav', 3, 0))).toMatch(/silent/);
    expect(listRoomSoundClips(home).every((clip) => clip.source === 'shipped')).toBe(true);
  });

  it('never writes through a link left where the clip goes', () => {
    expect(addRoomSoundClip(home, 'home', tone('fan.wav', 3)).ok).toBe(true);
    const target = join(scratch, 'elsewhere.wav');
    writeFileSync(target, 'untouched');
    const stored = join(operatorClipsDir(home, 'home'), 'fan.wav');
    rmSync(stored);
    symlinkSync(target, stored);
    expect(addRoomSoundClip(home, 'home', tone('fan.wav', 3))).toMatchObject({ ok: false });
    expect(readFileSync(target, 'utf8')).toBe('untouched');
  });

  it('keeps a stored name to plain characters', () => {
    expect(clipFileName('/some/where/Café  Noise!!.wav')).toBe('caf-noise.wav');
    expect(clipFileName('../../..wav')).toBe('clip.wav');
    expect(clipFileName('x'.repeat(200))).toHaveLength(52);
  });
});

describe('the room sound of one call', () => {
  it('is none when the receptionist has none', () => {
    expect(openRoomSound(home, ROOM_SOUND_DEFAULTS, 8000)).toBeUndefined();
  });

  it('is the chosen kind, at the rate of the stream and the level set', () => {
    const opened = openRoomSound(home, { ...ROOM_SOUND_DEFAULTS, choice: 'office', level_dbfs: -36 }, 8000, () => 0.3);
    expect(opened?.kind).toBe('office');
    expect(opened?.clip.source).toBe('shipped');
    const bed = opened?.mixer.bed(8000 * 4) ?? new Int16Array(0);
    expect(rmsDbfs(bed)).toBeGreaterThan(-38);
    expect(rmsDbfs(bed)).toBeLessThan(-34);
  });

  it('is one of the ticked kinds for random, a different one from call to call', () => {
    const settings = { ...ROOM_SOUND_DEFAULTS, choice: 'random' as const, kinds: ['traffic', 'music'] as const };
    const seen = new Set<string>();
    for (const roll of [0, 0.2, 0.49, 0.5, 0.8, 0.999]) {
      const opened = openRoomSound(home, { ...settings, kinds: [...settings.kinds] }, 8000, () => roll);
      if (opened) seen.add(opened.kind);
    }
    expect([...seen].sort()).toEqual(['music', 'traffic']);
  });

  it('picks nothing when no ticked kind has a clip, and never a kind that was not ticked', () => {
    const random = { ...ROOM_SOUND_DEFAULTS, choice: 'random' as const, kinds: ['home' as const] };
    expect(pickRoomSoundKind(random, () => 0.99)).toBe('home');
    expect(
      pickRoomSoundKind(
        random,
        () => 0.5,
        () => false,
      ),
    ).toBeUndefined();
    expect(pickRoomSoundKind({ ...random, kinds: [] })).toBeUndefined();
    expect(
      pickRoomSoundKind({ ...random, choice: 'traffic' }, undefined, (kind) => kind !== 'traffic'),
    ).toBeUndefined();
  });
});
