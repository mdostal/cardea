import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import {
  addRoomSoundClip,
  clipFileName,
  clipsOfKind,
  listRoomSoundClips,
  openHoldMusic,
  openRoomSound,
  operatorBedsRoot,
  operatorClipsDir,
  removeRoomSoundClip,
  shippedClipPath,
  shippedClipsDir,
  storeRoomSoundClip,
} from '../../src/room-sound/clips.js';
import { pickRoomSoundKind, ROOM_SOUND_DEFAULTS, SHIPPED_ROOM_SOUND_KINDS } from '../../src/room-sound/kinds.js';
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

const db = (ratio: number) => 20 * Math.log10(ratio);
const rmsOf = (part: Float64Array) => Math.sqrt(part.reduce((sum, x) => sum + x * x, 0) / part.length);
const levels = (all: Float64Array, length: number) => {
  const whole = rmsOf(all);
  return Array.from({ length: Math.floor(all.length / length) }, (_, i) =>
    db(rmsOf(all.subarray(i * length, (i + 1) * length)) / whole),
  );
};

/** The share of the power between two frequencies, from 40 frames of 1024 samples spread over the minute. */
function spectrum(samples: Float64Array, rate: number) {
  const size = 1024;
  const power = new Float64Array(size / 2);
  for (let frame = 0; frame < 40; frame += 1) {
    const from = Math.floor((frame / 40) * (samples.length - size));
    for (let k = 0; k < size / 2; k += 1) {
      let re = 0;
      let im = 0;
      for (let n = 0; n < size; n += 1) {
        const x = (samples[from + n] as number) * Math.sin((Math.PI * n) / size) ** 2;
        re += x * Math.cos((2 * Math.PI * k * n) / size);
        im += x * Math.sin((2 * Math.PI * k * n) / size);
      }
      power[k] = (power[k] as number) + re * re + im * im;
    }
  }
  const total = power.reduce((a, b) => a + b, 0);
  return (low: number, high: number) =>
    power.reduce((sum, p, k) => sum + ((k * rate) / size >= low && (k * rate) / size < high ? p : 0), 0) / total;
}

describe('the beds shipped with Cardea (PANT-4293)', () => {
  const beds = SHIPPED_ROOM_SOUND_KINDS.map((kind) => {
    const audio = readWav(readFileSync(shippedClipPath(kind)));
    return { kind, audio, samples: Float64Array.from(audio.samples) };
  });

  it.each(beds)('$kind is a minute of phone sound that stays level, with nothing standing above it', (bed) => {
    const { samples, audio } = bed;
    expect(audio.sampleRate).toBe(8000);
    expect(samples.length).toBe(60 * 8000);
    const peak = samples.reduce((most, x) => Math.max(most, Math.abs(x)), 0);
    expect(db(peak / rmsOf(samples))).toBeLessThan(12.5);
    // Half a second is what a listener takes for one event; 20 ms is a click.
    for (const level of levels(samples, 4000)) expect(Math.abs(level)).toBeLessThan(2.5);
    for (const level of levels(samples, 160)) expect(level).toBeLessThan(6.5);
  });

  it.each(beds)('$kind has no seam: the step from its end to its start is one of its own steps', ({ samples }) => {
    const steps = Array.from(samples, (x, i) => Math.abs(x - (samples[(i + 1) % samples.length] as number)));
    const seam = steps.at(-1) as number;
    const usual = steps.toSorted((a, b) => a - b)[Math.floor(steps.length * 0.99)] as number;
    expect(seam).toBeLessThan(usual);
    // Nor a change of level: the half second over the seam is as loud as any other.
    const over = Float64Array.from(
      { length: 4000 },
      (_, i) => samples[(samples.length - 2000 + i) % samples.length] as number,
    );
    expect(Math.abs(db(rmsOf(over) / rmsOf(samples)))).toBeLessThan(2.5);
  });

  it.each(beds)('$kind is dull: most of it is low, and hardly anything hisses', ({ samples }) => {
    const share = spectrum(samples, 8000);
    expect(share(0, 800)).toBeGreaterThan(0.75);
    expect(share(2500, 4000)).toBeLessThan(0.01);
    // No single tone: no band of 8 Hz holds a tenth of it.
    for (let hz = 0; hz < 4000; hz += 8) expect(share(hz, hz + 8)).toBeLessThan(0.1);
  });

  it.each(beds)('$kind repeats nothing within the minute', ({ samples }) => {
    // Half a second here and there compared with any other place of the minute: what was copied would match itself. The sound is
    // thinned to 2 kHz, where nearly all of it is.
    const thin = Float64Array.from({ length: samples.length / 4 }, (_, i) => {
      const at = i * 4;
      return (
        ((samples[at] as number) +
          (samples[at + 1] as number) +
          (samples[at + 2] as number) +
          (samples[at + 3] as number)) /
        4
      );
    });
    const long = 1000;
    const all = rmsOf(thin);
    let most = 0;
    for (let from = 0; from < thin.length - long; from += 30_000) {
      const piece = thin.subarray(from, from + long);
      const scale = long * rmsOf(piece) * all;
      for (let at = 0; at < thin.length - long; at += 1) {
        if (Math.abs(at - from) < long) continue;
        let sum = 0;
        for (let i = 0; i < long; i += 1) sum += (piece[i] as number) * (thin[at + i] as number);
        most = Math.max(most, Math.abs(sum) / scale);
      }
    }
    expect(most).toBeLessThan(0.6);
  });

  it('are what the generator in the repository writes, byte for byte, and small', () => {
    const script = fileURLToPath(new URL('../../../../scripts/make-room-sounds.mjs', import.meta.url));
    execFileSync(process.execPath, [script, scratch]);
    const files = readdirSync(shippedClipsDir()).filter((name) => name.endsWith('.wav'));
    expect(files.sort()).toEqual(readdirSync(scratch).sort());
    for (const name of files) {
      expect(readFileSync(join(scratch, name)).equals(readFileSync(join(shippedClipsDir(), name))), name).toBe(true);
    }
    const size = files.reduce((sum, name) => sum + statSync(join(shippedClipsDir(), name)).size, 0);
    expect(size).toBeLessThan(2.5 * 1024 * 1024);
  }, 60_000);

  it('have a NOTICE next to them naming every file, its source and its licence', () => {
    const notice = readFileSync(join(shippedClipsDir(), 'NOTICE'), 'utf8');
    for (const name of readdirSync(shippedClipsDir())) if (name !== 'NOTICE') expect(notice).toContain(name);
    expect(notice).not.toMatch(/traffic\.wav|call_centre\.wav/);
    expect(notice).toMatch(/^Source$/m);
    expect(notice).toMatch(/^Licence$/m);
    expect(notice).toContain('MIT');
  });

  it('are what a fresh install lists and plays', () => {
    const listed = listRoomSoundClips(home);
    expect(listed.map((clip) => clip.kind)).toEqual([...SHIPPED_ROOM_SOUND_KINDS]);
    expect(listed.every((clip) => clip.source === 'shipped')).toBe(true);
  });

  it('leave the music a caller waits with as loud as it was', () => {
    expect(rmsDbfs(openHoldMusic(8000)?.bed(8000 * 5) ?? new Int16Array(1))).toBeCloseTo(-20, 0);
  });
});

describe('an operator adding a clip', () => {
  it('stores it in the install, private, and that kind then plays it instead of the shipped one', () => {
    const added = addRoomSoundClip(home, 'home', tone('My Fan (take 2).WAV', 10));
    expect(added).toMatchObject({ ok: true, seconds: 10, replaced: false });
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
    expect(addRoomSoundClip(home, 'own', tone('quiet.wav', 10))).toMatchObject({ ok: true, replaced: false });
    expect(addRoomSoundClip(home, 'own', tone('quiet.wav', 14))).toMatchObject({
      ok: true,
      replaced: true,
      seconds: 14,
    });
    expect(clipsOfKind(home, 'own')).toHaveLength(1);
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
    expect(reason(tone('short.wav', 9))).toMatch(/10 to 120 seconds/);
    expect(reason(tone('long.wav', 121, 4000, 8000))).toMatch(/10 to 120 seconds/);
    expect(reason(tone('silent.wav', 10, 0))).toMatch(/silent/);
    expect(listRoomSoundClips(home).every((clip) => clip.source === 'shipped')).toBe(true);
  });

  it('never writes through a link left where the clip goes', () => {
    expect(addRoomSoundClip(home, 'home', tone('fan.wav', 10)).ok).toBe(true);
    const target = join(scratch, 'elsewhere.wav');
    writeFileSync(target, 'untouched');
    const stored = join(operatorClipsDir(home, 'home'), 'fan.wav');
    rmSync(stored);
    symlinkSync(target, stored);
    expect(addRoomSoundClip(home, 'home', tone('fan.wav', 10))).toMatchObject({ ok: false });
    expect(readFileSync(target, 'utf8')).toBe('untouched');
  });

  it('brings any recording to the level of the others, with a slammed door rounded off', () => {
    const samples = new Int16Array(44_100 * 10);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round(60 * Math.sin(i / 20)) + 400;
    samples.fill(30_000, 200_000, 200_400);
    const added = storeRoomSoundClip(home, 'own', 'My kitchen', writeWav(samples, 44_100));
    if (!added.ok) throw new Error(added.reason);
    const kept = readWav(readFileSync(added.clip.path));
    expect(kept.sampleRate).toBe(16_000);
    expect(statSync(added.clip.path).size).toBe(44 + 16_000 * 10);
    expect(kept.samples.reduce((most, x) => Math.max(most, Math.abs(x)), 0)).toBeLessThan(6700);
  });

  it('plays what was added for a kind that is gone as its nearest one, and deletes it by its name', () => {
    const old = join(operatorBedsRoot(home), 'call_centre');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'our-floor.wav'), writeWav(new Int16Array(16_000).fill(500), 8000));
    expect(clipsOfKind(home, 'office')).toMatchObject([{ kind: 'office', name: 'our-floor.wav', source: 'operator' }]);
    expect(removeRoomSoundClip(home, 'office', 'other.wav')).toBe(false);
    expect(removeRoomSoundClip(home, 'office', 'our-floor.wav')).toBe(true);
    expect(clipsOfKind(home, 'office')).toMatchObject([{ source: 'shipped' }]);
    expect(removeRoomSoundClip(home, 'office', 'office.wav')).toBe(false);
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
    const opened = openRoomSound(home, { ...ROOM_SOUND_DEFAULTS, choice: 'office', level_dbfs: -46 }, 8000, () => 0.3);
    expect(opened?.kind).toBe('office');
    expect(opened?.clip.source).toBe('shipped');
    const bed = opened?.mixer.bed(8000 * 4) ?? new Int16Array(0);
    expect(rmsDbfs(bed)).toBeGreaterThan(-47);
    expect(rmsDbfs(bed)).toBeLessThan(-45);
  });

  it('is nothing when the choice is a sound of your own and there is none, and never one of them by surprise', () => {
    expect(openRoomSound(home, { ...ROOM_SOUND_DEFAULTS, choice: 'own' }, 8000)).toBeUndefined();
    expect(ROOM_SOUND_DEFAULTS.kinds).not.toContain('own');
  });

  it('is one of the ticked kinds for random, a different one from call to call', () => {
    const settings = { ...ROOM_SOUND_DEFAULTS, choice: 'random' as const, kinds: ['fan', 'office'] as const };
    const seen = new Set<string>();
    for (const roll of [0, 0.2, 0.49, 0.5, 0.8, 0.999]) {
      const opened = openRoomSound(home, { ...settings, kinds: [...settings.kinds] }, 8000, () => roll);
      if (opened) seen.add(opened.kind);
    }
    expect([...seen].sort()).toEqual(['fan', 'office']);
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
    expect(pickRoomSoundKind({ ...random, choice: 'fan' }, undefined, (kind) => kind !== 'fan')).toBeUndefined();
  });
});
