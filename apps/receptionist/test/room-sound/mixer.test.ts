// The room sound mixer (D79): level, loop seam, stop on handover, no clipping.
import { describe, expect, it } from 'vitest';
import { ROOM_SOUND_LEVEL } from '../../src/room-sound/kinds.js';
import { clampRoomSoundLevel, createRoomSoundMixer, prepareRoomSoundLoop } from '../../src/room-sound/mixer.js';
import { rmsDbfs } from '../../src/room-sound/pcm.js';

const RATE = 8000;

/** A repeatable noise clip at a given amplitude. */
function noise(length: number, amplitude: number, seed = 7): Int16Array {
  let state = seed;
  const out = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out[i] = Math.round((state / 0xffffffff - 0.5) * 2 * amplitude);
  }
  return out;
}

const tone = (length: number, amplitude: number, hz = 300): Int16Array =>
  Int16Array.from({ length }, (_, i) => Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * amplitude));

const maxStep = (samples: Int16Array): number => {
  let max = 0;
  for (let i = 1; i < samples.length; i += 1) {
    max = Math.max(max, Math.abs((samples[i] as number) - (samples[i - 1] as number)));
  }
  return max;
};

describe('room sound level', () => {
  it.each([
    [200, 'a very quiet clip'],
    [30000, 'a very loud clip'],
  ])('puts the bed at -30 dBFS by default from %i (%s)', (amplitude) => {
    const mixer = createRoomSoundMixer({ clip: noise(RATE * 2, amplitude), sampleRate: RATE, random: () => 0 });
    expect(rmsDbfs(mixer.bed(RATE * 4))).toBeCloseTo(ROOM_SOUND_LEVEL.default, 0);
  });

  it('follows the level set for the receptionist', () => {
    const at = (levelDbfs: number) =>
      rmsDbfs(
        createRoomSoundMixer({ clip: noise(RATE * 2, 9000), sampleRate: RATE, levelDbfs, random: () => 0 }).bed(
          RATE * 4,
        ),
      );
    expect(at(-40)).toBeCloseTo(-40, 0);
    expect(at(-24)).toBeCloseTo(-24, 0);
  });

  it('never goes louder than the highest allowed level, or quieter than the lowest', () => {
    expect(clampRoomSoundLevel(0)).toBe(ROOM_SOUND_LEVEL.max);
    expect(clampRoomSoundLevel(-200)).toBe(ROOM_SOUND_LEVEL.min);
    expect(clampRoomSoundLevel(Number.NaN)).toBe(ROOM_SOUND_LEVEL.default);
    expect(clampRoomSoundLevel(undefined)).toBe(ROOM_SOUND_LEVEL.default);
    const loud = createRoomSoundMixer({ clip: noise(RATE, 9000), sampleRate: RATE, levelDbfs: 0, random: () => 0 });
    expect(rmsDbfs(loud.bed(RATE * 2))).toBeCloseTo(ROOM_SOUND_LEVEL.max, 0);
  });

  it('stays well under speech: a voice at -16 dBFS is at least 10 dB above the bed', () => {
    const voice = tone(RATE, 7300);
    const mixer = createRoomSoundMixer({ clip: noise(RATE * 2, 9000), sampleRate: RATE, random: () => 0 });
    expect(rmsDbfs(voice) - rmsDbfs(mixer.bed(RATE))).toBeGreaterThan(10);
  });

  it('gives silence for a silent clip instead of dividing by zero', () => {
    const mixer = createRoomSoundMixer({ clip: new Int16Array(RATE), sampleRate: RATE, random: () => 0 });
    expect(Array.from(mixer.bed(100)).every((s) => s === 0)).toBe(true);
  });
});

describe('room sound loop seam', () => {
  // A ramp ends far from where it starts: looped raw, the seam is one jump of the full height.
  const ramp = Int16Array.from({ length: RATE }, (_, i) => Math.round((i / RATE) * 20000));

  it('has no jump where the clip wraps around', () => {
    const fade = RATE / 4;
    const loop = prepareRoomSoundLoop(ramp, -30, fade);
    expect(loop.length).toBe(ramp.length - fade);
    const scale = (loop[fade + 100] as number) - (loop[fade + 99] as number);
    const seam = Math.abs((loop[0] as number) - (loop[loop.length - 1] as number));
    // The step across the seam is the clip's own step, not the ramp's height.
    expect(seam).toBeLessThan(Math.abs(scale) * 1.5 + 1e-6);
    const raw = prepareRoomSoundLoop(ramp, -30, 0);
    expect(Math.abs((raw[0] as number) - (raw[raw.length - 1] as number))).toBeGreaterThan(seam * 1000);
  });

  it('plays several loops in a row without a click', () => {
    const mixer = createRoomSoundMixer({ clip: ramp, sampleRate: RATE, random: () => 0.9 });
    const played = mixer.bed(RATE * 5);
    // Inside the cross-fade the ramp falls back to its start over a quarter second; no step is
    // anywhere near the ramp's height (about 2000 at this level).
    expect(maxStep(played)).toBeLessThan(20);
  });

  it('repeats exactly: the loop is one period', () => {
    const mixer = createRoomSoundMixer({
      clip: noise(4000, 9000),
      sampleRate: RATE,
      random: () => 0,
      crossfadeMs: 100,
    });
    const period = 4000 - 800;
    const played = mixer.bed(period * 3);
    expect(Array.from(played.subarray(0, period))).toEqual(Array.from(played.subarray(period, period * 2)));
    expect(Array.from(played.subarray(0, period))).toEqual(Array.from(played.subarray(period * 2)));
  });

  it('starts at a different point in the loop on each call', () => {
    const clip = noise(RATE, 9000);
    const first = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0 }).bed(200);
    const second = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.5 }).bed(200);
    const again = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.5 }).bed(200);
    expect(Array.from(second)).not.toEqual(Array.from(first));
    expect(Array.from(again)).toEqual(Array.from(second));
    // random() can return a value just under 1: the start stays inside the loop.
    expect(() => createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.999999999 }).bed(10)).not.toThrow();
  });

  it('keeps going across bed and mix calls: one position for both', () => {
    const clip = noise(RATE, 9000);
    const whole = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.2 }).bed(300);
    const split = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.2 });
    const parts = [...split.bed(100), ...split.mix(new Int16Array(100)), ...split.bed(100)];
    expect(parts).toEqual(Array.from(whole));
  });

  it('hands out one whole loop from the same start point', () => {
    const clip = noise(RATE, 9000);
    const mixer = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.3 });
    const loop = mixer.loop();
    expect(Array.from(mixer.bed(loop.length))).toEqual(Array.from(loop));
  });
});

describe('room sound never covers or clips the voice', () => {
  it('never clips, even under a voice at full scale', () => {
    const voice = tone(RATE, 32767);
    voice[10] = -32768;
    voice[11] = 32767;
    const mixer = createRoomSoundMixer({
      clip: noise(RATE * 2, 30000),
      sampleRate: RATE,
      levelDbfs: ROOM_SOUND_LEVEL.max,
      random: () => 0,
    });
    const out = mixer.mix(voice);
    for (let i = 0; i < out.length; i += 1) {
      const spoken = voice[i] as number;
      // No wrap-around: the sum keeps the voice's sign and never passes full scale.
      expect(Math.abs(out[i] as number)).toBeLessThanOrEqual(32768);
      if (Math.abs(spoken) > 30000) expect(Math.sign(out[i] as number)).toBe(Math.sign(spoken));
    }
    expect(out[10]).toBe(-32768);
    expect(out[11]).toBe(32767);
  });

  it('leaves the voice as it was: what is added is only the bed', () => {
    const voice = tone(RATE, 12000);
    const clip = noise(RATE * 2, 9000);
    const alone = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.4 }).bed(voice.length);
    const mixed = createRoomSoundMixer({ clip, sampleRate: RATE, random: () => 0.4 }).mix(voice);
    for (let i = 0; i < voice.length; i += 1) {
      expect((mixed[i] as number) - (voice[i] as number)).toBe(alone[i]);
    }
    // The voice is some 20 dB above what was added to it.
    const added = Int16Array.from(mixed, (s, i) => s - (voice[i] as number));
    expect(rmsDbfs(voice) - rmsDbfs(added)).toBeGreaterThan(18);
  });

  it('does not change the length or the input', () => {
    const voice = tone(333, 5000);
    const copy = Int16Array.from(voice);
    const mixer = createRoomSoundMixer({ clip: noise(RATE, 9000), sampleRate: RATE, random: () => 0 });
    expect(mixer.mix(voice)).toHaveLength(333);
    expect(Array.from(voice)).toEqual(Array.from(copy));
    expect(mixer.bed(0)).toHaveLength(0);
  });
});

describe('room sound stops on handover', () => {
  it('fades out within a few milliseconds and stays silent', () => {
    const mixer = createRoomSoundMixer({ clip: noise(RATE, 9000), sampleRate: RATE, random: () => 0, fadeOutMs: 40 });
    expect(mixer.stopped).toBe(false);
    mixer.bed(500);
    mixer.stop();
    expect(mixer.stopped).toBe(true);
    const fade = mixer.bed(320);
    // The fade is a fade, not a cut: its first half is louder than its second.
    expect(rmsDbfs(fade.subarray(0, 160))).toBeGreaterThan(rmsDbfs(fade.subarray(160)));
    expect(Array.from(mixer.bed(RATE)).every((s) => s === 0)).toBe(true);
  });

  it('passes the voice through untouched once stopped', () => {
    const voice = tone(RATE, 12000);
    const mixer = createRoomSoundMixer({ clip: noise(RATE, 9000), sampleRate: RATE, random: () => 0, fadeOutMs: 10 });
    mixer.stop();
    mixer.mix(voice.subarray(0, 80));
    expect(Array.from(mixer.mix(voice))).toEqual(Array.from(voice));
  });

  it('stays stopped when stop is called again mid-fade', () => {
    const mixer = createRoomSoundMixer({ clip: noise(RATE, 9000), sampleRate: RATE, random: () => 0, fadeOutMs: 40 });
    mixer.stop();
    mixer.bed(200);
    mixer.stop();
    mixer.bed(200);
    expect(Array.from(mixer.bed(400)).every((s) => s === 0)).toBe(true);
  });
});
