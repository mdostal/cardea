// PANT-2785: WAV in, 8 kHz mu-law out. The tone a voice makes is the tone the line plays, at the same
// level; what lies above the line's band is filtered out before it can fold back in; every common WAV
// layout reads; anything else is refused.
import { describe, expect, it } from 'vitest';
import {
  decodeWav,
  encodeMulaw,
  LINE_RATE,
  linearToMulaw,
  lineFromStream,
  mulawToLinear,
  resample,
  wavToLine,
} from '../../src/speech/telephone-audio.js';
import { GOOGLE_SHAPE, linePitch, toneWav } from '../support/fake-tts.js';

const rms = (samples: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += (samples[i] as number) ** 2;
  return Math.sqrt(sum / samples.length);
};
/** The middle of a signal: the resampler's edges see half a kernel. */
const middle = (samples: Float32Array) => samples.subarray(samples.length / 4, (samples.length * 3) / 4);

describe('telephone audio', () => {
  it('turns a Gemini-shaped WAV (24 kHz mono 16-bit) into 8 kHz mu-law at the same pitch and level', () => {
    const line = wavToLine(toneWav({ rate: 24000, channels: 1, float: false, toneHz: 1000 }, 1, 0.5));
    expect(line.length).toBe(LINE_RATE);
    expect(Math.abs(linePitch(line) - 1000)).toBeLessThan(10);
    const level = rms(Array.from(line, (byte) => mulawToLinear(byte) / 32768).slice(2000, 6000));
    expect(level).toBeGreaterThan((0.5 / Math.SQRT2) * 0.95);
    expect(level).toBeLessThan((0.5 / Math.SQRT2) * 1.05);
  });

  it('low-passes before it decimates: a tone above the line band does not alias into it', () => {
    for (const [rate, toneHz] of [
      [24000, 6000],
      [24000, 5000],
      [48000, 11000],
      [16000, 4500],
    ] as const) {
      const input = decodeWav(toneWav({ rate, channels: 1, float: false, toneHz }, 1, 0.5));
      const out = resample(input, LINE_RATE);
      // At least 40 dB down from the input (6 kHz would come back as a loud 2 kHz without the filter).
      expect(rms(middle(out.samples)), `${toneHz} Hz at ${rate}`).toBeLessThan(rms(input.samples) / 100);
    }
    // A voice's own band passes: 300 Hz to 3.2 kHz keeps its level.
    for (const toneHz of [300, 1000, 2500, 3200]) {
      const input = decodeWav(toneWav({ rate: 24000, channels: 1, float: false, toneHz }, 1, 0.5));
      const out = resample(input, LINE_RATE);
      const ratio = rms(middle(out.samples)) / rms(input.samples);
      expect(ratio, `${toneHz} Hz`).toBeGreaterThan(0.95);
      expect(ratio, `${toneHz} Hz`).toBeLessThan(1.05);
    }
  });

  it('reads stereo float, 8-bit, 24-bit, extensible and streamed WAVs, and a chunk before the data', () => {
    const stereo = decodeWav(toneWav({ rate: 48000, channels: 2, float: true, toneHz: 500 }, 0.5));
    expect(stereo.rate).toBe(48000);
    expect(stereo.samples.length).toBe(24000);
    expect(Math.abs(linePitch(encodeMulaw(resample(stereo, LINE_RATE).samples)) - 500)).toBeLessThan(10);

    const wav16 = Buffer.from(toneWav({ rate: 16000, channels: 1, float: false, toneHz: 400 }, 0.25));
    // 8-bit unsigned and 24-bit signed, from the same samples.
    const frames = (wav16.length - 44) / 2;
    const of = (bits: number) => {
      const width = bits / 8;
      const out = Buffer.alloc(44 + frames * width);
      wav16.copy(out, 0, 0, 44);
      out.writeUInt32LE(16000 * width, 28);
      out.writeUInt16LE(width, 32);
      out.writeUInt16LE(bits, 34);
      out.writeUInt32LE(frames * width, 40);
      for (let i = 0; i < frames; i++) {
        const value = wav16.readInt16LE(44 + i * 2);
        if (bits === 8) out.writeUInt8(Math.round(value / 256) + 128, 44 + i);
        else out.writeIntLE(value * 256, 44 + i * 3, 3);
      }
      return out;
    };
    const reference = decodeWav(wav16).samples;
    for (const bits of [8, 24]) {
      const read = decodeWav(of(bits)).samples;
      expect(read.length).toBe(reference.length);
      for (let i = 0; i < read.length; i += 97)
        expect(Math.abs((read[i] as number) - (reference[i] as number))).toBeLessThan(bits === 8 ? 0.01 : 1e-4);
    }

    // WAVE_FORMAT_EXTENSIBLE with a PCM sub-format, a LIST chunk of odd length first, and a streamed size.
    const data = wav16.subarray(44);
    const header = Buffer.alloc(12 + 8 + 40 + 8 + 4 + 8);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(0xffffffff, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(40, 16);
    header.writeUInt16LE(0xfffe, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24);
    header.writeUInt32LE(32000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.writeUInt16LE(22, 36);
    header.writeUInt16LE(16, 38);
    header.writeUInt16LE(1, 44); // the sub-format GUID starts with the real format: PCM
    header.write('LIST', 60, 'ascii');
    header.writeUInt32LE(3, 64);
    header.write('ab', 68, 'ascii'); // three bytes and a pad byte
    header.write('data', 72, 'ascii');
    header.writeUInt32LE(0xffffffff, 76);
    const extensible = decodeWav(Buffer.concat([header, data]));
    expect(extensible.samples).toEqual(reference);
  });

  it('refuses what is not a PCM or float WAV', () => {
    expect(() => decodeWav(Uint8Array.from([0xff, 0xf3, 0x84, 0xc4, 1, 2, 3, 4]))).toThrow('not a WAV file');
    const adpcm = Buffer.from(toneWav({ rate: 8000, channels: 1, float: false, toneHz: 400 }, 0.1));
    adpcm.writeUInt16LE(2, 20);
    expect(() => decodeWav(adpcm)).toThrow('not supported');
    const empty = Buffer.from(toneWav({ rate: 8000, channels: 1, float: false, toneHz: 400 }, 0.1)).subarray(0, 36);
    expect(() => decodeWav(empty)).toThrow('no audio');
  });

  it('encodes G.711 mu-law', () => {
    expect(linearToMulaw(0)).toBe(0xff);
    expect(linearToMulaw(32767)).toBe(0x80);
    expect(linearToMulaw(-32768)).toBe(0x00);
    for (let value = -32000; value <= 32000; value += 1234) {
      const back = mulawToLinear(linearToMulaw(value));
      // mu-law keeps about 3 % of the magnitude, and a few steps near silence.
      expect(Math.abs(back - value)).toBeLessThanOrEqual(Math.max(8, Math.abs(value) * 0.035));
    }
  });
});

it('speech in pieces of any size reaches the line as the same sound as the whole of it (PANT-3705)', () => {
  const wav = Buffer.from(toneWav(GOOGLE_SHAPE, 0.5));
  const whole = wavToLine(wav);
  const pcm = wav.subarray(44);
  for (const size of [2, 50, 962, 4800, pcm.length]) {
    const line = lineFromStream();
    const out: Buffer[] = [];
    let first = 0;
    for (let at = 0; at < pcm.length; at += size) {
      const piece = line.push(pcm.subarray(at, at + size));
      if (piece.length > 0) first ||= at + size;
      out.push(piece);
    }
    out.push(line.end());
    const joined = Buffer.concat(out);
    expect(joined.length, `${size}`).toBe(whole.length);
    let apart = 0;
    for (let i = 0; i < whole.length; i++) {
      apart = Math.max(apart, Math.abs(mulawToLinear(joined[i] as number) - mulawToLinear(whole[i] as number)));
    }
    // One step of the line's own coding at this level.
    expect(apart, `${size}`).toBeLessThanOrEqual(1100);
    // The first sound is there after a few milliseconds of speech, not at its end.
    if (size < 1000) expect(first).toBeLessThan(2000);
  }
});
