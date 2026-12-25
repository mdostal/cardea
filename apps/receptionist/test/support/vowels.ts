// Sung vowels for tests of the face's mouth (PANT-3421, PANT-3430): harmonics of a pitch shaped by three formant
// resonances, so the voice analyser hears a pitched, voiced sound with the vowel's formants.

export type VowelShape = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';

/** Formants (F1, F2, F3 in Hz) of an adult male voice for each vowel; the tests make the sound from them. */
export const VOWELS: Record<VowelShape, [number, number, number]> = {
  aa: [800, 1250, 2600],
  ih: [290, 2300, 3000],
  ou: [330, 800, 2400],
  ee: [480, 1900, 2600],
  oh: [500, 880, 2500],
};

/** A sung vowel: harmonics of `f0` shaped by three formant resonances, `scale` moving every formant. */
export function vowel(formants: [number, number, number], f0: number, rate: number, seconds: number, scale = 1) {
  const out = new Float32Array(Math.round(rate * seconds));
  const bandwidths = [80, 100, 140];
  for (let h = 1; h * f0 < rate / 2 && h * f0 < 4500; h++) {
    const fh = h * f0;
    let gain = 1 / h;
    for (let k = 0; k < 3; k++) {
      const f = (formants[k] ?? 0) * scale;
      gain /= Math.sqrt((fh * fh - f * f) ** 2 / f ** 4 + ((fh * (bandwidths[k] ?? 0)) / (f * f)) ** 2);
    }
    for (let i = 0; i < out.length; i++)
      out[i] = (out[i] ?? 0) + gain * Math.sin((2 * Math.PI * fh * i) / rate + h * 1.3);
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] = ((out[i] ?? 0) / peak) * 0.3;
  return out;
}

/** `samples` as a 16-bit mono WAV file. */
export function wav(samples: Float32Array, rate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++)
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767), 44 + i * 2);
  return buf;
}
