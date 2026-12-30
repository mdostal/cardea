// Plain audio arithmetic for room sound: 16-bit mono samples, G.711 mu-law (what a carrier media
// stream carries), WAV files and levels. No dependency; the clips are short.

const BIAS = 0x84;
const CLIP = 32635;

/** One 16-bit sample as a G.711 mu-law byte. */
export function muLawEncodeSample(sample: number): number {
  let value = Math.max(-CLIP, Math.min(CLIP, Math.round(sample)));
  const sign = value < 0 ? 0x80 : 0;
  if (value < 0) value = -value;
  value += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (value & mask) === 0 && exponent > 0; mask >>= 1) exponent -= 1;
  const mantissa = (value >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** One G.711 mu-law byte as a 16-bit sample. */
export function muLawDecodeSample(byte: number): number {
  const value = ~byte & 0xff;
  const exponent = (value >> 4) & 0x07;
  const magnitude = (((value & 0x0f) << 3) + BIAS) << exponent;
  return value & 0x80 ? BIAS - magnitude : magnitude - BIAS;
}

export function muLawDecode(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = muLawDecodeSample(bytes[i] as number);
  return out;
}

export function muLawEncode(samples: Int16Array): Buffer {
  const out = Buffer.alloc(samples.length);
  for (let i = 0; i < samples.length; i += 1) out[i] = muLawEncodeSample(samples[i] as number);
  return out;
}

/** The RMS level of 16-bit samples in dBFS; silence is -Infinity. */
export function rmsDbfs(samples: Int16Array): number {
  if (samples.length === 0) return Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += (samples[i] as number) * (samples[i] as number);
  const rms = Math.sqrt(sum / samples.length) / 32768;
  return rms === 0 ? Number.NEGATIVE_INFINITY : 20 * Math.log10(rms);
}

/** Linear resampling; enough for a quiet background bed. */
export function resample(samples: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return samples;
  const length = Math.max(1, Math.floor((samples.length * to) / from));
  const out = new Int16Array(length);
  const step = from / to;
  if (to < from) {
    // Going down: average the samples each output sample covers, so nothing folds back as hiss.
    for (let i = 0; i < length; i += 1) {
      const start = Math.floor(i * step);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * step)));
      let sum = 0;
      for (let j = start; j < end; j += 1) sum += samples[j] as number;
      out[i] = Math.round(sum / (end - start));
    }
    return out;
  }
  for (let i = 0; i < length; i += 1) {
    const at = i * step;
    const low = Math.min(samples.length - 1, Math.floor(at));
    const high = Math.min(samples.length - 1, low + 1);
    const part = at - low;
    out[i] = Math.round((samples[low] as number) * (1 - part) + (samples[high] as number) * part);
  }
  return out;
}

export interface WavAudio {
  sampleRate: number;
  /** Mono; a file with more channels is averaged down. */
  samples: Int16Array;
}

export class WavError extends Error {}

/** Reads a WAV file of 16-bit PCM or of G.711 mu-law, which the shipped and the kept beds are stored in. Anything else is refused with a reason a person can act on. */
export function readWav(file: Uint8Array): WavAudio {
  const data = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (data.length < 12 || data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') {
    throw new WavError('it is not a WAV file');
  }
  let format: { channels: number; sampleRate: number; muLaw: boolean } | undefined;
  for (let at = 12; at + 8 <= data.length; ) {
    const id = data.toString('latin1', at, at + 4);
    const size = data.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > data.length) throw new WavError('its format block is cut short');
      const tag = data.readUInt16LE(body);
      const extensible = tag === 0xfffe && size >= 26 && data.readUInt16LE(body + 24) === 1;
      const channels = data.readUInt16LE(body + 2);
      const sampleRate = data.readUInt32LE(body + 4);
      const bits = data.readUInt16LE(body + 14);
      const muLaw = tag === 7 && bits === 8;
      if (!muLaw && ((tag !== 1 && !extensible) || bits !== 16)) throw new WavError('it must be 16-bit PCM');
      if (channels < 1 || channels > 2) throw new WavError('it must be mono or stereo');
      if (sampleRate < 8000 || sampleRate > 48000) throw new WavError('its sample rate must be 8000 to 48000 Hz');
      format = { channels, sampleRate, muLaw };
    } else if (id === 'data') {
      if (format === undefined) throw new WavError('its format block is missing');
      const end = Math.min(data.length, body + size);
      const width = format.muLaw ? 1 : 2;
      const frames = Math.floor((end - body) / (width * format.channels));
      const samples = new Int16Array(frames);
      for (let i = 0; i < frames; i += 1) {
        let sum = 0;
        for (let c = 0; c < format.channels; c += 1) {
          const from = body + (i * format.channels + c) * width;
          sum += format.muLaw ? muLawDecodeSample(data[from] as number) : data.readInt16LE(from);
        }
        samples[i] = Math.round(sum / format.channels);
      }
      return { sampleRate: format.sampleRate, samples };
    }
    at = body + size + (size % 2);
  }
  throw new WavError('it holds no audio');
}

/** A mono WAV file of the samples: 16-bit PCM, or half as large as G.711 mu-law. */
export function writeWav(samples: Int16Array, sampleRate: number, format: 'pcm' | 'mu-law' = 'pcm'): Buffer {
  const width = format === 'pcm' ? 2 : 1;
  const out = Buffer.alloc(44 + samples.length * width);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + samples.length * width, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(format === 'pcm' ? 1 : 7, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * width, 28);
  out.writeUInt16LE(width, 32);
  out.writeUInt16LE(width * 8, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(samples.length * width, 40);
  if (format === 'mu-law') {
    muLawEncode(samples).copy(out, 44);
    return out;
  }
  for (let i = 0; i < samples.length; i += 1) out.writeInt16LE(samples[i] as number, 44 + i * 2);
  return out;
}
