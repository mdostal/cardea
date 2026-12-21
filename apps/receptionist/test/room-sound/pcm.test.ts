import { describe, expect, it } from 'vitest';
import {
  muLawDecode,
  muLawDecodeSample,
  muLawEncode,
  muLawEncodeSample,
  readWav,
  resample,
  rmsDbfs,
  WavError,
  writeWav,
} from '../../src/room-sound/pcm.js';

describe('G.711 mu-law', () => {
  it('encodes the reference points of the standard', () => {
    expect(muLawEncodeSample(0)).toBe(0xff);
    expect(muLawEncodeSample(-1)).toBe(0x7f);
    expect(muLawEncodeSample(32767)).toBe(0x80);
    expect(muLawEncodeSample(-32768)).toBe(0x00);
    expect(muLawDecodeSample(0xff)).toBe(0);
    expect(muLawDecodeSample(0x80)).toBe(32124);
    expect(muLawDecodeSample(0x00)).toBe(-32124);
  });

  it('round-trips every byte, and every sample within the quantising step', () => {
    for (let byte = 0; byte < 256; byte += 1) {
      if (byte === 0x7f) continue; // negative zero decodes to 0, which encodes as 0xff
      expect(muLawEncodeSample(muLawDecodeSample(byte))).toBe(byte);
    }
    for (let sample = -32768; sample <= 32767; sample += 97) {
      const back = muLawDecodeSample(muLawEncodeSample(sample));
      expect(Math.abs(back - sample)).toBeLessThanOrEqual(Math.max(8, Math.abs(sample) * 0.07));
    }
    const samples = Int16Array.from([0, 100, -100, 5000, -5000, 30000]);
    expect(muLawDecode(muLawEncode(samples))).toHaveLength(6);
  });
});

describe('levels and rates', () => {
  it('measures a full-scale square at 0 dBFS and silence at minus infinity', () => {
    expect(rmsDbfs(Int16Array.from([32767, -32767, 32767, -32767]))).toBeCloseTo(0, 2);
    expect(rmsDbfs(new Int16Array(10))).toBe(Number.NEGATIVE_INFINITY);
    expect(rmsDbfs(new Int16Array(0))).toBe(Number.NEGATIVE_INFINITY);
  });

  it('resamples to the length the new rate needs and keeps the level', () => {
    const tone = Int16Array.from({ length: 16000 }, (_, i) =>
      Math.round(Math.sin((2 * Math.PI * 200 * i) / 16000) * 8000),
    );
    const down = resample(tone, 16000, 8000);
    const up = resample(tone, 16000, 48000);
    expect(down).toHaveLength(8000);
    expect(up).toHaveLength(48000);
    expect(rmsDbfs(down)).toBeCloseTo(rmsDbfs(tone), 0);
    expect(rmsDbfs(up)).toBeCloseTo(rmsDbfs(tone), 0);
    expect(resample(tone, 8000, 8000)).toBe(tone);
  });
});

describe('WAV files', () => {
  it('reads back what it wrote', () => {
    const samples = Int16Array.from([0, 1, -1, 32767, -32768, 1234]);
    const audio = readWav(writeWav(samples, 16000));
    expect(audio.sampleRate).toBe(16000);
    expect(Array.from(audio.samples)).toEqual(Array.from(samples));
  });

  it('averages stereo down to mono and skips other chunks', () => {
    const mono = writeWav(Int16Array.from([100, 300, -100, -300]), 8000);
    const stereo = Buffer.from(mono);
    stereo.writeUInt16LE(2, 22);
    stereo.writeUInt16LE(4, 32);
    expect(Array.from(readWav(stereo).samples)).toEqual([200, -200]);
    const list = Buffer.concat([
      mono.subarray(0, 36),
      Buffer.from('LIST\x03\x00\x00\x00abc\x00', 'latin1'),
      mono.subarray(36),
    ]);
    expect(Array.from(readWav(list).samples)).toEqual([100, 300, -100, -300]);
  });

  it.each([
    ['not a WAV file', Buffer.from('ID3 this is an mp3, not a wav file at all')],
    [
      '16-bit PCM',
      (() => {
        const wav = writeWav(new Int16Array(4), 8000);
        wav.writeUInt16LE(8, 34);
        return wav;
      })(),
    ],
    [
      '16-bit PCM',
      (() => {
        const wav = writeWav(new Int16Array(4), 8000);
        wav.writeUInt16LE(3, 20);
        return wav;
      })(),
    ],
    [
      'sample rate',
      (() => {
        const wav = writeWav(new Int16Array(4), 8000);
        wav.writeUInt32LE(96000, 24);
        return wav;
      })(),
    ],
    ['no audio', writeWav(new Int16Array(4), 8000).subarray(0, 36)],
  ])('refuses a file with the reason (%s)', (reason, file) => {
    expect(() => readWav(file)).toThrow(WavError);
    expect(() => readWav(file)).toThrow(reason);
  });
});
