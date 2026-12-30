// PANT-4293: what the page plays before a sound is chosen is what a call would carry.
import { expect, it } from 'vitest';
import { loadRoomSoundClip, shippedClipPath } from '../../src/room-sound/clips.js';
import { createRoomSoundMixer } from '../../src/room-sound/mixer.js';
import { muLawDecode, muLawEncode, readWav, rmsDbfs, writeWav } from '../../src/room-sound/pcm.js';
import { previewRoomSound } from '../../src/room-sound/preview.js';
import { wavToLine } from '../../src/speech/telephone-audio.js';

const RATE = 8000;
const clip = { path: shippedClipPath('office') };
const voice = writeWav(
  Int16Array.from({ length: 24_000 * 2 }, (_, i) => Math.round(9000 * Math.sin(i / 11))),
  24_000,
);

it('is the bed alone, the voice over it through the call’s mixer and codec, and the bed again', () => {
  const made = previewRoomSound({ clip, levelDbfs: -46, voice, random: () => 0.4 });
  if (!made) throw new Error('no preview');
  const { samples, sampleRate } = readWav(made.wav);
  expect(sampleRate).toBe(RATE);
  // Every value is one a phone line can carry.
  expect(muLawDecode(muLawEncode(samples))).toEqual(samples);

  // The same as a call's own steps, one after the other.
  const loaded = loadRoomSoundClip(clip, RATE);
  if (!loaded) throw new Error('no clip');
  const call = createRoomSoundMixer({ clip: loaded, sampleRate: RATE, levelDbfs: -46, random: () => 0.4 });
  const line = muLawDecode(wavToLine(voice));
  const before = call.bed(RATE * 1.5);
  const expected = [before, call.mix(line), call.bed(RATE * 3)].map((part) => muLawDecode(muLawEncode(part)));
  expect(Array.from(samples)).toEqual(expected.flatMap((part) => Array.from(part)));
  expect(rmsDbfs(samples.subarray(0, RATE * 1.5))).toBeCloseTo(-46, -0.3);
  expect(made.seconds).toBe(6.5);
});

it('plays the bed by itself without a voice, as loud as asked, and never louder than a call allows', () => {
  const level = (levelDbfs: number) => {
    const made = previewRoomSound({ clip, levelDbfs, random: () => 0 });
    return rmsDbfs(readWav(made?.wav ?? new Uint8Array()).samples);
  };
  expect(Math.abs(level(-50) + 50)).toBeLessThan(1);
  expect(Math.abs(level(-10) + 36)).toBeLessThan(1);
  expect(previewRoomSound({ clip: { path: '/nowhere.wav' }, levelDbfs: -46 })).toBeUndefined();
});
