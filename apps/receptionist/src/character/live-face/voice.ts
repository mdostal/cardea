// Mouth shapes from the voice itself (PANT-3422): the PCM being played is read for its loudness, whether it is
// voiced (a pitch, not breath or noise), its pitch, and its first two formants, which pick among the five VRM
// mouth shapes (aa, ih, ou, ee, oh) or closed. It works from the sound alone, so it fits every voice adapter
// and language; an adapter that has timed phonemes may turn them into the same frame with `phonemeVisemes`.
//
// `createVoiceAnalyser` runs inside the Meet page like the driver: it is sent as source text, so it uses
// nothing from outside its own body (no imports, no module constants) and only plain JavaScript.

export interface VoiceFrame {
  /** Loudness, 0..1. */
  level: number;
  /** Voiced speech: loud enough and with a pitch. Silence, breath and noise are not. */
  voiced: boolean;
  /** Mouth shape weights, 0..1; their sum is how open the mouth is. */
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
  /** 1 minus the sum of the shapes. */
  closed: number;
  /** Stress in the voice, 0..1: louder and higher than the voice has been lately. */
  stress: number;
  /** The lips are together, 0..1: a hum quieter than the voice around it, with nothing above it (m, b). */
  pressed?: number;
  /** A hiss such as s, sh or f, 0..1: the teeth nearly meet and the lips stay apart. */
  hiss?: number;
  /** Pitch and the first two formants in Hz; 0 when not voiced. */
  f0: number;
  f1: number;
  f2: number;
}

export interface VoiceAnalyser {
  /**
   * Reads the newest samples (-1..1) played at `sampleRate`; about 30 ms or more is wanted, and only the
   * newest 32 ms are used. Call it 30 times a second or more.
   */
  analyse(samples: ArrayLike<number>, sampleRate: number): VoiceFrame;
  /** Forgets the voice's recent loudness and pitch (a new speaker, or a new meeting). */
  reset(): void;
}

/** Builds an analyser for one voice. It keeps only the voice's recent loudness and pitch, for stress. */
export function createVoiceAnalyser(): VoiceAnalyser {
  // The five shapes by their typical first and second formants, in Hz: a, i, u, e, o as in Japanese or
  // Spanish, between adult male and female voices.
  const VOWELS: [string, number, number][] = [
    ['aa', 760, 1300],
    ['ih', 310, 2250],
    ['ou', 340, 860],
    ['ee', 480, 1880],
    ['oh', 520, 940],
  ];
  // How far, in natural-log Hz, a formant may sit from a shape's before it counts much less.
  const SPREAD = 0.2;
  // Below this RMS the voice is silent; it must also have a pitch (normalized autocorrelation) above VOICING.
  const FLOOR = 0.008;
  const VOICING = 0.5;
  // How far a hum's upper part lies below it, in decibels.
  const HUM_FROM = 14;
  const ORDER = 12;
  const STEP = 20;
  const LOW = 200;
  const HIGH = 3200;
  let tables: { rate: number; cos: Float64Array; sin: Float64Array } | undefined;
  let window: Float64Array | undefined;
  // A hiss swings to the other side within this long, which a vowel does not; a breath is quieter than one.
  const HISS_SECONDS = 1 / 16_000;
  const HISS_FLOOR = 0.015;
  let meanLogRms: number | undefined;
  // How loud the voice has been in the last third of a second.
  let recent = 0;
  let meanLogF0: number | undefined;

  const silent = (level: number, hiss = 0, pressed = 0): VoiceFrame => ({
    level,
    voiced: false,
    aa: 0,
    ih: 0,
    ou: 0,
    ee: 0,
    oh: 0,
    closed: 1,
    stress: 0,
    pressed,
    hiss,
    f0: 0,
    f1: 0,
    f2: 0,
  });

  return {
    reset() {
      meanLogRms = undefined;
      meanLogF0 = undefined;
      recent = 0;
    },
    analyse(samples: ArrayLike<number>, sampleRate: number): VoiceFrame {
      const rate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
      const total = samples.length;
      const used = Math.min(total, Math.round(rate * 0.032));
      if (used < rate * 0.01) return silent(0);
      const from = total - used;
      let energy = 0;
      for (let i = from; i < total; i++) {
        const v = Number(samples[i]) || 0;
        energy += v * v;
      }
      const rms = Math.sqrt(energy / used);
      const level = Math.min(1, rms * 3.5);
      recent = Math.max(rms, recent * 0.91);
      // The newest 10 ms decide silence, so the mouth closes as soon as the voice stops.
      const tailFrom = total - Math.round(rate * 0.01);
      let tail = 0;
      for (let i = tailFrom; i < total; i++) {
        const v = Number(samples[i]) || 0;
        tail += v * v;
      }
      if (rms < FLOOR || Math.sqrt(tail / (total - tailFrom)) < FLOOR) return silent(level);

      const lag = Math.max(1, Math.round(rate * HISS_SECONDS));
      let swing = 0;
      for (let i = from + lag; i < total; i++)
        swing += ((Number(samples[i]) || 0) - (Number(samples[i - lag]) || 0)) ** 2;
      const hiss = rms < HISS_FLOOR ? 0 : Math.min(1, Math.max(0, (swing / Math.max(energy, 1e-12) - 0.6) / 0.5));

      // Down to about 11-12 kHz by averaging, which is all the first two formants need.
      const factor = Math.max(1, Math.round(rate / 11025));
      const fs = rate / factor;
      const n = Math.floor(used / factor);
      const x = new Float64Array(n);
      let mean = 0;
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let k = 0; k < factor; k++) sum += Number(samples[from + i * factor + k]) || 0;
        x[i] = sum / factor;
        mean += x[i] ?? 0;
      }
      mean /= n;
      for (let i = 0; i < n; i++) x[i] = (x[i] ?? 0) - mean;

      // Lips together: the sound is a hum with nothing above it, and quieter than the voice just before.
      let low = 0;
      let high = 0;
      for (let i = 1; i < n; i++) {
        // The slow part of the sound, and what is left above it (about 500 Hz between them).
        const slow =
          ((x[i - 2] ?? 0) + (x[i - 1] ?? 0) * 2 + (x[i] ?? 0) * 2 + (x[i + 1] ?? 0) * 2 + (x[i + 2] ?? 0)) / 8;
        low += slow * slow;
        high += ((x[i] ?? 0) - slow) ** 2;
      }
      const hum = Math.min(1, Math.max(0, (-10 * Math.log10((high + 1e-12) / (low + 1e-12)) - HUM_FROM) / 6));
      const pressed = hum * Math.min(1, Math.max(0, (0.75 - rms / recent) / 0.15));

      // Voicing and pitch: the normalized autocorrelation at lags for 70-400 Hz. The shortest lag that is
      // nearly as good as the best avoids taking half the pitch.
      const minLag = Math.floor(fs / 400);
      const maxLag = Math.min(Math.ceil(fs / 70), n - 32);
      const scores = new Float64Array(maxLag + 1);
      let best = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let xy = 0;
        let xx = 0;
        let yy = 0;
        for (let i = 0; i + lag < n; i++) {
          const a = x[i] ?? 0;
          const b = x[i + lag] ?? 0;
          xy += a * b;
          xx += a * a;
          yy += b * b;
        }
        const r = xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
        scores[lag] = r;
        if (r > best) best = r;
      }
      if (best < VOICING) return silent(level, hiss);
      let pitchLag = maxLag;
      for (let lag = minLag + 1; lag < maxLag; lag++) {
        const r = scores[lag] ?? 0;
        if (r >= best * 0.9 && r >= (scores[lag - 1] ?? 0) && r >= (scores[lag + 1] ?? 0)) {
          pitchLag = lag;
          break;
        }
      }
      const f0 = fs / pitchLag;

      // The spectral envelope by linear prediction: pre-emphasis, a Hamming window, autocorrelation and
      // Levinson-Durbin, then the envelope 1/|A(f)|^2 every 20 Hz from 200 to 3200 Hz.
      if (!window || window.length !== n) {
        window = new Float64Array(n);
        for (let i = 0; i < n; i++) window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1));
      }
      const y = new Float64Array(n);
      for (let i = n - 1; i >= 0; i--) y[i] = ((x[i] ?? 0) - (i > 0 ? 0.9 * (x[i - 1] ?? 0) : 0)) * (window[i] ?? 0);
      const r = new Float64Array(ORDER + 1);
      for (let lag = 0; lag <= ORDER; lag++) {
        let sum = 0;
        for (let i = 0; i + lag < n; i++) sum += (y[i] ?? 0) * (y[i + lag] ?? 0);
        r[lag] = sum;
      }
      r[0] = (r[0] ?? 0) * 1.0001 + 1e-12;
      const a = new Float64Array(ORDER + 1);
      const prev = new Float64Array(ORDER + 1);
      a[0] = 1;
      let error = r[0] ?? 1;
      for (let i = 1; i <= ORDER; i++) {
        let acc = r[i] ?? 0;
        for (let j = 1; j < i; j++) acc += (a[j] ?? 0) * (r[i - j] ?? 0);
        const k = -acc / error;
        prev.set(a);
        for (let j = 1; j < i; j++) a[j] = (prev[j] ?? 0) + k * (prev[i - j] ?? 0);
        a[i] = k;
        error *= 1 - k * k;
        if (error <= 0) break;
      }
      const points = Math.floor((HIGH - LOW) / STEP) + 1;
      if (!tables || tables.rate !== fs) {
        const cos = new Float64Array(points * ORDER);
        const sin = new Float64Array(points * ORDER);
        for (let p = 0; p < points; p++) {
          const w = (2 * Math.PI * (LOW + p * STEP)) / fs;
          for (let j = 1; j <= ORDER; j++) {
            cos[p * ORDER + j - 1] = Math.cos(w * j);
            sin[p * ORDER + j - 1] = Math.sin(w * j);
          }
        }
        tables = { rate: fs, cos, sin };
      }
      const envelope = new Float64Array(points);
      for (let p = 0; p < points; p++) {
        let re = 1;
        let im = 0;
        for (let j = 1; j <= ORDER; j++) {
          re += (a[j] ?? 0) * (tables.cos[p * ORDER + j - 1] ?? 0);
          im -= (a[j] ?? 0) * (tables.sin[p * ORDER + j - 1] ?? 0);
        }
        envelope[p] = Math.log(1 / (re * re + im * im + 1e-12));
      }
      // A formant is the strongest envelope peak in its range, placed between points by a parabola.
      const peak = (lo: number, hi: number) => {
        let at = -1;
        for (let p = 1; p < points - 1; p++) {
          const f = LOW + p * STEP;
          if (f < lo || f > hi) continue;
          const e = envelope[p] ?? 0;
          if (e >= (envelope[p - 1] ?? 0) && e > (envelope[p + 1] ?? 0) && (at < 0 || e > (envelope[at] ?? 0))) at = p;
        }
        if (at < 0) return 0;
        const l = envelope[at - 1] ?? 0;
        const c = envelope[at] ?? 0;
        const h = envelope[at + 1] ?? 0;
        const bend = l - 2 * c + h;
        const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - h)) / bend)) : 0;
        return LOW + (at + shift) * STEP;
      };
      const f1 = peak(220, 1000);
      const f2 = f1 > 0 ? peak(Math.max(f1 + 200, 640), 3000) : 0;
      if (f1 <= 0 || f2 <= 0) return silent(level, hiss, pressed);

      // Each shape weighs by how near its formants are, sharpened so the nearest one leads.
      const weights: Record<string, number> = {};
      let sum = 0;
      for (const [name, v1, v2] of VOWELS) {
        const d1 = Math.log(f1 / v1) / SPREAD;
        const d2 = Math.log(f2 / v2) / SPREAD;
        const w = Math.exp(-(d1 * d1 + d2 * d2));
        weights[name] = w;
        sum += w;
      }
      // How open: from a whisper of a voice to a full one, eased so quiet speech still moves the lips.
      const open = Math.min(1, Math.sqrt(Math.max(0, rms - FLOOR) / 0.12));
      for (const [name] of VOWELS) weights[name] = sum > 0 ? ((weights[name] ?? 0) / sum) * open : 0;

      // Stress: louder and higher than the slow averages of this voice.
      const logRms = Math.log(rms);
      const logF0 = Math.log(f0);
      meanLogRms = meanLogRms === undefined ? logRms : meanLogRms + (logRms - meanLogRms) * 0.03;
      meanLogF0 = meanLogF0 === undefined ? logF0 : meanLogF0 + (logF0 - meanLogF0) * 0.03;
      const stress = Math.min(1, Math.max(0, ((logRms - meanLogRms) / 0.7) * 0.5 + ((logF0 - meanLogF0) / 0.12) * 0.5));
      const aa = weights.aa ?? 0;
      const ih = weights.ih ?? 0;
      const ou = weights.ou ?? 0;
      const ee = weights.ee ?? 0;
      const oh = weights.oh ?? 0;
      return {
        level,
        voiced: true,
        aa,
        ih,
        ou,
        ee,
        oh,
        closed: Math.max(0, 1 - open),
        stress,
        pressed,
        hiss,
        f0,
        f1,
        f2,
      };
    },
  };
}

/**
 * The mouth shape for a phoneme, for voice adapters that report timed phonemes (IPA, ARPAbet or plain
 * vowel letters). Never required: the analyser above needs only the sound. Unknown phonemes and closed-lip
 * consonants give closed.
 */
export function phonemeVisemes(phoneme: string): Pick<VoiceFrame, 'aa' | 'ih' | 'ou' | 'ee' | 'oh' | 'closed'> {
  const p = phoneme
    .trim()
    .toLowerCase()
    .replace(/[0-9ːˈˌ]/g, '');
  const table: Record<string, Partial<Record<'aa' | 'ih' | 'ou' | 'ee' | 'oh', number>>> = {
    a: { aa: 1 },
    aa: { aa: 1 },
    ah: { aa: 0.8 },
    ae: { aa: 0.6, ee: 0.4 },
    ɑ: { aa: 1 },
    æ: { aa: 0.6, ee: 0.4 },
    ʌ: { aa: 0.8 },
    ə: { aa: 0.4 },
    ay: { aa: 0.7, ih: 0.3 },
    aw: { aa: 0.6, ou: 0.4 },
    i: { ih: 1 },
    iy: { ih: 1 },
    ih: { ih: 0.8 },
    ɪ: { ih: 0.8 },
    y: { ih: 0.6 },
    j: { ih: 0.6 },
    u: { ou: 1 },
    uw: { ou: 1 },
    uh: { ou: 0.7 },
    ʊ: { ou: 0.7 },
    w: { ou: 0.8 },
    e: { ee: 1 },
    eh: { ee: 0.9 },
    ey: { ee: 0.8, ih: 0.2 },
    ɛ: { ee: 0.9 },
    er: { ee: 0.5, ou: 0.3 },
    ɝ: { ee: 0.5, ou: 0.3 },
    o: { oh: 1 },
    ow: { oh: 0.8, ou: 0.2 },
    ao: { oh: 1 },
    ɔ: { oh: 1 },
    oy: { oh: 0.7, ih: 0.3 },
  };
  const shape = table[p] ?? {};
  const aa = shape.aa ?? 0;
  const ih = shape.ih ?? 0;
  const ou = shape.ou ?? 0;
  const ee = shape.ee ?? 0;
  const oh = shape.oh ?? 0;
  return { aa, ih, ou, ee, oh, closed: Math.max(0, 1 - aa - ih - ou - ee - oh) };
}
