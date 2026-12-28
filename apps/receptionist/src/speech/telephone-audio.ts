// Finished speech in, what a phone line's media stream carries out (PANT-2785): a WAV file of any
// common sample rate becomes 8 kHz mono G.711 mu-law. The resampler low-passes before it decimates, so
// the top of a 24 kHz voice does not fold back into the line as hiss. No dependencies; pure functions.

/** The sample rate of a phone line. */
export const LINE_RATE = 8000;

/** Mono samples in -1..1 at `rate`. */
export interface Pcm {
  rate: number;
  samples: Float32Array;
}

/** The longest audio one call may decode: ten minutes at 48 kHz, far past any spoken line. */
const MAX_FRAMES = 48000 * 600;

const ascii = (bytes: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

/** Reads a PCM or IEEE-float WAV and mixes it down to mono. Throws on anything else. */
export function decodeWav(input: Uint8Array): Pcm {
  if (input.length < 12 || !ascii(input, 0, 'RIFF') || !ascii(input, 8, 'WAVE')) throw new Error('not a WAV file');
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let format: { tag: number; channels: number; rate: number; bits: number; align: number } | undefined;
  let at = 12;
  while (at + 8 <= input.length) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (ascii(input, at, 'fmt ')) {
      if (size < 16 || body + 16 > input.length) throw new Error('WAV format chunk is short');
      let tag = view.getUint16(body, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (tag === 0xfffe && size >= 26 && body + 26 <= input.length) tag = view.getUint16(body + 24, true);
      format = {
        tag,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        align: view.getUint16(body + 12, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (ascii(input, at, 'data')) {
      if (format === undefined) throw new Error('WAV data before its format');
      // A streamed WAV says 0 or 0xffffffff for a size it did not know yet: the data runs to the end.
      const end = size === 0 || size === 0xffffffff ? input.length : Math.min(input.length, body + size);
      return pcmOf(view, body, end, format);
    }
    at = body + size + (size % 2);
  }
  throw new Error('WAV file has no audio');
}

function pcmOf(
  view: DataView,
  start: number,
  end: number,
  { tag, channels, rate, bits, align }: { tag: number; channels: number; rate: number; bits: number; align: number },
): Pcm {
  const pcm = tag === 1 && (bits === 8 || bits === 16 || bits === 24 || bits === 32);
  const float = tag === 3 && bits === 32;
  if (!pcm && !float) throw new Error('WAV encoding is not supported');
  if (channels < 1 || channels > 8 || rate < 4000 || rate > 192000) throw new Error('WAV layout is not supported');
  const width = bits / 8;
  const step = Math.max(align, width * channels);
  const frames = Math.min(Math.floor((end - start) / step), MAX_FRAMES);
  const read = (at: number): number => {
    if (float) return view.getFloat32(at, true);
    switch (bits) {
      case 8:
        return (view.getUint8(at) - 128) / 128;
      case 16:
        return view.getInt16(at, true) / 32768;
      case 24:
        return ((view.getInt8(at + 2) << 16) | (view.getUint8(at + 1) << 8) | view.getUint8(at)) / 8388608;
      default:
        return view.getInt32(at, true) / 2147483648;
    }
  };
  const samples = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) sum += read(start + frame * step + channel * width);
    samples[frame] = sum / channels;
  }
  return { rate, samples };
}

/** Zero crossings on each side of the kernel's centre: enough for a steep, quiet stop band. */
const ZEROS = 16;

/**
 * Resamples with a Blackman-windowed sinc whose cutoff sits below the lower of the two Nyquist
 * frequencies (at 0.45 of the lower rate: 3.6 kHz for a phone line), so nothing above the line's
 * band aliases into it.
 */
export function resample(pcm: Pcm, rate: number): Pcm {
  if (pcm.rate === rate) return { rate, samples: pcm.samples.slice() };
  const { samples } = pcm;
  const ratio = pcm.rate / rate;
  /** The cutoff as a fraction of the input sample rate. */
  const cutoff = (0.45 * Math.min(pcm.rate, rate)) / pcm.rate;
  const half = Math.ceil(ZEROS / (2 * cutoff));
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  for (let n = 0; n < length; n++) {
    const centre = n * ratio;
    const first = Math.max(0, Math.ceil(centre - half));
    const last = Math.min(samples.length - 1, Math.floor(centre + half));
    let sum = 0;
    let weights = 0;
    for (let k = first; k <= last; k++) {
      const x = k - centre;
      const arg = 2 * cutoff * x;
      const sinc = arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
      const window = 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half);
      const weight = sinc * window;
      sum += (samples[k] as number) * weight;
      weights += weight;
    }
    out[n] = weights === 0 ? 0 : sum / weights;
  }
  return { rate, samples: out };
}

const BIAS = 0x84;
const CLIP = 32635;

/** One 16-bit linear sample as a G.711 mu-law byte. */
export function linearToMulaw(value: number): number {
  let sample = Math.max(-32768, Math.min(32767, Math.round(value)));
  const sign = sample < 0 ? 0x80 : 0;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** One G.711 mu-law byte as a 16-bit linear sample. */
export function mulawToLinear(byte: number): number {
  const value = ~byte & 0xff;
  const exponent = (value >> 4) & 0x07;
  const magnitude = ((((value & 0x0f) << 3) + BIAS) << exponent) - BIAS;
  return value & 0x80 ? -magnitude : magnitude;
}

/** Encodes mono samples in -1..1 as mu-law bytes. */
export function encodeMulaw(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = linearToMulaw((samples[i] as number) * 32767);
  return out;
}

/** A WAV file as the bytes a phone line plays: 8 kHz mono mu-law. */
export function wavToLine(wav: Uint8Array): Buffer {
  return encodeMulaw(resample(decodeWav(wav), LINE_RATE).samples);
}

/** The rate a speech adapter streams its samples at (`TtsAdapter.stream`), three times a phone line's. */
const STREAM_RATE = 24000;
/** Samples on each side of an output sample that its value is made of; the same kernel as `resample`. */
const REACH = 54;

/**
 * Speech as it is made: raw mono 16-bit samples at 24 kHz go in, in pieces of whole samples, and what a phone line
 * plays comes out as soon as enough of it is there. The same bytes as the whole line at once, but for the last few
 * milliseconds before each piece's end, which wait for the next piece.
 */
export function lineFromStream(): { push(bytes: Uint8Array): Buffer; end(): Buffer } {
  const step = STREAM_RATE / LINE_RATE;
  /** Samples not used up yet; the first one is number `from` of the line. */
  let kept = new Float32Array(0);
  let from = 0;
  let next = 0;
  const take = (last: boolean): Buffer => {
    const have = from + kept.length;
    const ready = Math.max(0, Math.floor(((last ? have : have - REACH) - next) / step));
    if (ready === 0) return Buffer.alloc(0);
    // Whole steps before the first new sample, so the output of `resample` falls on the same instants.
    const lead = Math.min(next, Math.ceil(REACH / step) * step);
    const part = kept.subarray(next - lead - from, Math.min(kept.length, next + ready * step + REACH - from));
    const made = resample({ rate: STREAM_RATE, samples: part }, LINE_RATE).samples;
    const out = encodeMulaw(made.subarray(lead / step, lead / step + ready));
    next += ready * step;
    const drop = Math.max(0, next - Math.ceil(REACH / step) * step - from);
    kept = kept.slice(drop);
    from += drop;
    return out;
  };
  return {
    push(bytes) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const grown = new Float32Array(kept.length + (bytes.length >> 1));
      grown.set(kept);
      for (let i = 0; i < bytes.length >> 1; i++) grown[kept.length + i] = view.getInt16(i * 2, true) / 32768;
      kept = grown;
      return take(false);
    },
    end: () => take(true),
  };
}
