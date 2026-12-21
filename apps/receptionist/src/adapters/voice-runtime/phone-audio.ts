// Audio conversion between the phone and Gemini Live and LiveKit (PANT-2921). Plivo carries 8 kHz mu-law both
// ways; Live hears 16 kHz 16-bit PCM and speaks 24 kHz 16-bit PCM, little-endian, mono. The
// conversions are plain and deterministic: mu-law per ITU-T G.711, linear interpolation up from
// 8 kHz, and a three-sample average down from 24 kHz (a box filter, enough for a voice line).

/** Bytes of 8 kHz mu-law per millisecond. */
export const MULAW_BYTES_PER_MS = 8;

const BIAS = 0x84;
const CLIP = 32635;

/** One 16-bit sample to a mu-law byte. */
export function linearToMulaw(sample: number): number {
  let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** One mu-law byte to a 16-bit sample. */
export function mulawToLinear(byte: number): number {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  return sign ? -magnitude : magnitude;
}

const DECODE = Int16Array.from({ length: 256 }, (_, byte) => mulawToLinear(byte));

/** 8 kHz mu-law to 16 kHz 16-bit PCM (little-endian bytes): Live's input format. */
export function mulaw8kToPcm16k(mulaw: Uint8Array): Buffer {
  const out = Buffer.alloc(mulaw.length * 4);
  for (let i = 0; i < mulaw.length; i++) {
    const a = DECODE[mulaw[i] as number] as number;
    const b = DECODE[mulaw[Math.min(i + 1, mulaw.length - 1)] as number] as number;
    out.writeInt16LE(a, i * 4);
    out.writeInt16LE(Math.round((a + b) / 2), i * 4 + 2);
  }
  return out;
}

/**
 * 24 kHz 16-bit PCM (little-endian bytes) to 8 kHz mu-law: Live's output format to the phone. A
 * trailing odd byte, or one or two samples short of three, is dropped.
 */
export function pcm24kToMulaw8k(pcm: Uint8Array): Buffer {
  const view = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = Math.floor(view.length / 2);
  const out = Buffer.alloc(Math.floor(samples / 3));
  for (let i = 0; i < out.length; i++) {
    const at = i * 6;
    const sum = view.readInt16LE(at) + view.readInt16LE(at + 2) + view.readInt16LE(at + 4);
    out[i] = linearToMulaw(sum / 3);
  }
  return out;
}

/** Any-rate 16-bit PCM to 8 kHz mu-law, by nearest sample: for TTS audio, whatever its rate. */
export function pcmToMulaw8k(pcm: Uint8Array, rate: number): Buffer {
  if (!Number.isInteger(rate) || rate < 8000) throw new RangeError('PCM rate must be a whole number of at least 8000');
  if (rate === 24000) return pcm24kToMulaw8k(pcm);
  const view = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = Math.floor(view.length / 2);
  const out = Buffer.alloc(Math.floor((samples * 8000) / rate));
  for (let i = 0; i < out.length; i++) {
    const from = Math.min(samples - 1, Math.floor((i * rate) / 8000));
    out[i] = linearToMulaw(view.readInt16LE(from * 2));
  }
  return out;
}

/** The PCM samples and rate of a 16-bit mono or stereo WAV (first channel); `undefined` when it is not one. */
export function wavPcm(wav: Uint8Array): { pcm: Buffer; rate: number } | undefined {
  const bytes = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    return undefined;
  }
  let at = 12;
  let rate: number | undefined;
  let channels = 1;
  let bits = 0;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('ascii', at, at + 4);
    let size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      if (bytes.readUInt16LE(body) !== 1) return undefined; // PCM only.
      channels = bytes.readUInt16LE(body + 2);
      rate = bytes.readUInt32LE(body + 4);
      bits = bytes.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (rate === undefined || bits !== 16 || channels < 1) return undefined;
      // Streamed WAV often says 0 or 0xffffffff for the data size: read to the end then.
      if (size === 0 || body + size > bytes.length) size = bytes.length - body;
      const data = bytes.subarray(body, body + size);
      if (channels === 1) return { pcm: Buffer.from(data), rate };
      const frames = Math.floor(data.length / (2 * channels));
      const mono = Buffer.alloc(frames * 2);
      for (let i = 0; i < frames; i++) mono.writeInt16LE(data.readInt16LE(i * 2 * channels), i * 2);
      return { pcm: mono, rate };
    }
    at = body + size + (size % 2);
  }
  return undefined;
}
