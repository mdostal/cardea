#!/usr/bin/env node
// Makes the room sounds that ship with Cardea (D79, PANT-4293): four soft beds of a minute each, and the
// short music a caller hears while people are rung. Every sample is computed here from a seeded random
// generator and plain arithmetic: no recording, no sample library, no real or cloned voice and no
// speech service goes in, so they are the project's own work under the project's licence (see the
// NOTICE next to them). Running it again writes the same files.
//
// A bed is built on a circle: every filter and echo has run one whole lap before the lap that is
// kept, and what is laid near the end runs on at the start. So its last sample leads to its first.
// It is stored as a phone line carries it, 8 kHz mono G.711 mu-law: a minute is 480 KB.
//
// Usage: node scripts/make-room-sounds.mjs [out-dir]
//   default out-dir: apps/receptionist/src/room-sound/clips
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 8000;
const SECONDS = 60;
const N = RATE * SECONDS;
const HOLD_RATE = 16000;
const HOLD_SECONDS = 6;
const TAU = Math.PI * 2;
/** The level the files are stored at; the mixer sets the level a call hears. */
const STORED_DBFS = -26;

/** A small seeded generator (mulberry32): the same seed gives the same clip. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (rng, low, high) => low + rng() * (high - low);

const rms = (track) => {
  let sum = 0;
  for (let i = 0; i < track.length; i += 1) sum += track[i] * track[i];
  return Math.sqrt(sum / track.length) || 1;
};

/** Adds `track` to `into` at an RMS level relative to 1. */
function add(into, track, level) {
  const gain = level / rms(track);
  for (let i = 0; i < into.length; i += 1) into[i] += track[i] * gain;
}

/** Runs `step` around the circle twice and keeps the second lap, so its end leads into its start. */
function lap(track, step) {
  const out = new Float64Array(N);
  for (let i = 0; i < N; i += 1) step(track[i], i);
  for (let i = 0; i < N; i += 1) out[i] = step(track[i], i);
  return out;
}

/** A low-pass, high-pass or band-pass biquad (RBJ cookbook) whose centre can be moved as it runs. */
function biquad(kind, hz, q = Math.SQRT1_2) {
  let [b0, b1, b2, a1, a2] = [0, 0, 0, 0, 0];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  const tune = (f) => {
    const w = (TAU * Math.min(f, RATE * 0.45)) / RATE;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    b0 = (kind === 'band' ? alpha : kind === 'low' ? (1 - cos) / 2 : (1 + cos) / 2) / a0;
    b1 = kind === 'band' ? 0 : kind === 'low' ? 2 * b0 : -2 * b0;
    b2 = kind === 'band' ? -b0 : b0;
    a1 = (-2 * cos) / a0;
    a2 = (1 - alpha) / a0;
  };
  tune(hz);
  return {
    tune,
    run(x) {
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      [x2, x1, y2, y1] = [x1, x, y1, y];
      return y;
    },
  };
}

const low = (track, hz) => lap(track, biquad('low', hz).run);
const high = (track, hz) => lap(track, biquad('high', hz).run);

/** The gentle slope of a one-pole low-pass: air has no edge where it stops. */
function soft(track, hz) {
  const keep = Math.exp((-TAU * hz) / RATE);
  let y = 0;
  return lap(track, (x) => {
    y = x * (1 - keep) + y * keep;
    return y;
  });
}

const white = (rng) => Float64Array.from({ length: N }, () => rng() * 2 - 1);

/** Slow drift around 1, whole turns per minute, so it too closes on itself. */
function drift(rng, track, depth) {
  const waves = Array.from({ length: 9 }, (_, n) => ({ turns: n + 1, phase: rng() }));
  return track.map((x, i) => {
    let sum = 0;
    for (const { turns, phase } of waves) sum += Math.sin(TAU * ((turns * i) / N + phase)) / turns;
    return x * (1 + (depth * sum) / 2);
  });
}

/** Lays `piece` at `at` on the circle. */
function lay(into, piece, at, gain) {
  for (let i = 0; i < piece.length; i += 1) into[(at + i) % N] += piece[i] * gain;
}

/** The air of a room: what is left when nothing happens. */
const air = (rng) => drift(rng, low(soft(high(white(rng), 60), 260), 1800), 0.12);

/** A room around a sound: four echoes that feed back, then two that smear them. */
function room(track, dark) {
  const wet = new Float64Array(N);
  for (const [ms, back] of [
    [43.1, 0.83],
    [51.7, 0.81],
    [61.3, 0.78],
    [71.9, 0.75],
  ]) {
    const line = new Float64Array(Math.round((ms / 1000) * RATE));
    let at = 0;
    let dull = 0;
    const echo = lap(track, (x) => {
      const old = line[at];
      dull = old * 0.6 + dull * 0.4;
      line[at] = x + dull * back;
      at = (at + 1) % line.length;
      return old;
    });
    for (let i = 0; i < N; i += 1) wet[i] += echo[i];
  }
  let smeared = wet;
  for (const ms of [12.7, 5.3]) {
    const line = new Float64Array(Math.round((ms / 1000) * RATE));
    let at = 0;
    smeared = lap(smeared, (x) => {
      const old = line[at];
      const inside = x + old * 0.6;
      line[at] = inside;
      at = (at + 1) % line.length;
      return old - inside * 0.6;
    });
  }
  return high(low(smeared, dark), 110);
}

// The mouth shapes a far-off talker moves between: two resonances each, in Hz. They are the textbook
// ranges of open, mid and closed vowels, used only to make a buzz sound like talk behind a wall.
const SHAPES = [
  [730, 1090],
  [270, 2290],
  [300, 870],
  [530, 1840],
  [570, 840],
  [440, 1020],
  [660, 1720],
];

/**
 * One far-off talker for the whole minute: a buzz at a wandering pitch through two moving resonances,
 * in syllables, phrases and pauses of random length. It is babble by construction: no word is in it.
 */
function talker(rng, out, loudness) {
  const pitch = rng() < 0.5 ? between(rng, 90, 135) : between(rng, 165, 225);
  const bands = [biquad('band', 500, 4), biquad('band', 1500, 5)];
  const piece = new Float64Array(N);
  let phase = rng();
  let f0 = pitch;
  let from = SHAPES[Math.floor(rng() * SHAPES.length)];
  const start = Math.floor(rng() * N);
  let at = 0;
  while (at < N) {
    const syllables = 3 + Math.floor(rng() * 10);
    const loud = between(rng, 0.6, 1);
    for (let s = 0; s < syllables && at < N; s += 1) {
      const length = Math.floor(between(rng, 0.12, 0.28) * RATE);
      const to = SHAPES[Math.floor(rng() * SHAPES.length)];
      const target = pitch * between(rng, 0.88, 1.18) * (1 - (s / syllables) * 0.12);
      for (let i = 0; i < length && at < N; i += 1, at += 1) {
        const part = i / length;
        if (i % 32 === 0) for (let b = 0; b < 2; b += 1) bands[b].tune(from[b] + (to[b] - from[b]) * part);
        f0 += (target - f0) * 0.0016;
        phase = (phase + f0 / RATE) % 1;
        const source = 2 * phase - 1 + (rng() * 2 - 1) * 0.15;
        // The last tenth of a second of the minute fades, so a cut syllable does not click.
        const end = Math.min(1, (N - at) / (0.1 * RATE));
        piece[at] = (bands[0].run(source) + bands[1].run(source) * 0.4) * Math.sin(Math.PI * part) * loud * end;
      }
      from = to;
    }
    at += Math.floor(between(rng, 0.4, 3.5) * RATE);
  }
  lay(out, piece, start, loudness / rms(piece));
}

/** Many of them in a room, dull with distance: a murmur and not voices. */
function murmur(rng, count, dark) {
  const out = new Float64Array(N);
  for (let t = 0; t < count; t += 1) talker(rng, out, between(rng, 0.5, 1));
  return room(out, dark);
}

/** `count` times spread over the minute: one in each equal part of it, so they neither bunch nor beat. */
const spread = (rng, count) =>
  Array.from({ length: count }, (_, n) => Math.floor(((n + between(rng, 0.05, 0.95)) / count) * N) % N);

/** Dull soft knocks: steps on another floor, a door, a hand on a desk. No two are the same. */
function knocks(rng, count, { from, to, seconds }) {
  const out = new Float64Array(N);
  for (const at of spread(rng, count)) {
    const length = Math.floor(RATE * seconds * between(rng, 0.6, 1.4));
    const gain = between(rng, 0.3, 1);
    lay(
      out,
      Float64Array.from({ length }, (_, i) => (rng() * 2 - 1) * Math.sin((Math.PI * i) / length) ** 1.5),
      at,
      gain,
    );
  }
  return high(low(out, to), from);
}

/** Cups put down across the room, each of another size. */
function cups(rng, count) {
  const out = new Float64Array(N);
  for (const at of spread(rng, count)) {
    const size = between(rng, 0.85, 1.15);
    const parts = [
      [1500, 1, 22],
      [2150, 0.5, 30],
      [2700, 0.25, 38],
    ].map(([hz, loud, fade]) => [hz * size * between(rng, 0.96, 1.04), loud, fade]);
    lay(
      out,
      Float64Array.from({ length: Math.floor(RATE * 0.35) }, (_, i) => {
        const t = i / RATE;
        let sum = 0;
        for (const [hz, loud, fade] of parts) sum += loud * Math.sin(TAU * hz * t) * Math.exp(-t * fade);
        return sum * Math.min(1, t * 250);
      }),
      at,
      between(rng, 0.4, 1),
    );
  }
  return room(out, 2600);
}

const BEDS = {
  // A fan turning in the room: air, and a little more of it in the middle.
  fan(rng) {
    const out = new Float64Array(N);
    add(out, air(rng), 1);
    add(out, drift(rng, low(high(white(rng), 90), 420), 0.05), 0.35);
    return out;
  },
  // Somebody's house: air, and now and then something soft in another room.
  home(rng) {
    const out = new Float64Array(N);
    add(out, air(rng), 1);
    add(out, knocks(rng, 23, { from: 80, to: 700, seconds: 0.5 }), 0.22);
    add(out, knocks(rng, 9, { from: 60, to: 300, seconds: 0.14 }), 0.12);
    return out;
  },
  // An office with the door open: air, a few people far off, hands on keyboards.
  office(rng) {
    const out = new Float64Array(N);
    add(out, air(rng), 1);
    add(out, drift(rng, murmur(rng, 10, 700), 0.3), 0.24);
    add(out, knocks(rng, 150, { from: 900, to: 2800, seconds: 0.018 }), 0.045);
    return out;
  },
  // A coffee shop from a corner table: air, the murmur of many, a cup now and then.
  coffee_shop(rng) {
    const out = new Float64Array(N);
    add(out, air(rng), 0.75);
    add(out, drift(rng, murmur(rng, 34, 850), 0.2), 0.55);
    add(out, cups(rng, 7), 0.07);
    return out;
  },
};

// Four slow chords on a soft pad with a few bell-like notes above. Written here; not a tune
// anyone else wrote.
function holdMusic(rng) {
  const N = HOLD_RATE * HOLD_SECONDS;
  const RATE = HOLD_RATE;
  const out = new Float64Array(N);
  const chords = [
    [130.81, 196.0, 246.94, 329.63],
    [110.0, 164.81, 261.63, 329.63],
    [87.31, 174.61, 220.0, 261.63],
    [98.0, 146.83, 246.94, 293.66],
  ];
  const bar = HOLD_SECONDS / chords.length;
  chords.forEach((chord, c) => {
    const start = c * bar;
    for (const hz of chord) {
      const drift = between(rng, 0.997, 1.003);
      const shift = rng() * TAU;
      for (let i = 0; i < N; i += 1) {
        // Each chord swells in, holds and lets go into the next; the last one wraps to the first.
        let t = i / RATE - start;
        if (t < -bar) t += HOLD_SECONDS;
        if (t > HOLD_SECONDS - bar) t -= HOLD_SECONDS;
        if (t < -0.5 || t > bar + 0.7) continue;
        const swell = Math.min(1, Math.max(0, (t + 0.5) / 0.9)) * Math.min(1, Math.max(0, (bar + 0.7 - t) / 1.1));
        const now = i / RATE;
        out[i] +=
          swell *
          swell *
          (Math.sin(TAU * hz * now + shift) +
            0.5 * Math.sin(TAU * hz * drift * now) +
            0.18 * Math.sin(TAU * hz * 2 * now + shift));
      }
    }
  });
  const scale = [523.25, 587.33, 659.25, 783.99, 880.0];
  const bells = new Float64Array(N);
  for (let n = 0; n < 5; n += 1) {
    const hz = scale[Math.floor(rng() * scale.length)];
    const start = Math.floor((n * 1.2 + between(rng, 0.1, 0.5)) * RATE);
    for (let i = 0; i < RATE * 1.6; i += 1) {
      const t = i / RATE;
      const strike = Math.min(1, t * 200) * Math.exp(-t * 3.2);
      // A note that rings past the end comes back in at the start, so the loop is whole.
      bells[(start + i) % N] += strike * (Math.sin(TAU * hz * t) + 0.25 * Math.sin(TAU * hz * 2 * t));
    }
  }
  add(out, bells, rms(out) * 0.35);
  return out;
}

/** One 16-bit sample as a G.711 mu-law byte (the same table as src/room-sound/pcm.ts). */
function muLaw(sample) {
  let value = Math.max(-32635, Math.min(32635, Math.round(sample)));
  const sign = value < 0 ? 0x80 : 0;
  value = Math.abs(value) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (value & mask) === 0 && exponent > 0; mask >>= 1) exponent -= 1;
  return ~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 0x0f)) & 0xff;
}

/** A mono WAV file: G.711 mu-law (`tag` 7, one byte a sample) or 16-bit PCM (`tag` 1). */
function wav(samples, { tag, rate }) {
  const width = tag === 7 ? 1 : 2;
  const out = Buffer.alloc(44 + samples.length * width);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + samples.length * width, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(tag, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * width, 28);
  out.writeUInt16LE(width, 32);
  out.writeUInt16LE(width * 8, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(samples.length * width, 40);
  samples.forEach((sample, i) => {
    if (tag === 7) out[44 + i] = muLaw(sample);
    else out.writeInt16LE(sample, 44 + i * 2);
  });
  return out;
}

const outDir = process.argv[2] ?? fileURLToPath(new URL('../apps/receptionist/src/room-sound/clips', import.meta.url));
mkdirSync(outDir, { recursive: true });
const write = (name, bytes, about) => {
  writeFileSync(join(outDir, name), bytes);
  console.log(`${name}  ${about}  ${bytes.length} bytes`);
};
const stored = 32768 * 10 ** (STORED_DBFS / 20);

Object.entries(BEDS).forEach(([kind, make], index) => {
  const track = make(seeded(4293 + index));
  // Nothing stands above the bed: peaks are rounded off towards four times its level.
  const gain = 1 / rms(track);
  const samples = track.map((x) => Math.tanh((x * gain) / 4) * 4 * stored);
  write(`${kind}.wav`, wav(samples, { tag: 7, rate: RATE }), `${SECONDS}s  ${RATE} Hz mono mu-law`);
});

const music = holdMusic(seeded(7903));
const gain = stored / rms(music);
const held = Int16Array.from(music, (x) => Math.round(Math.tanh((x * gain) / 20000) * 20000));
write('hold_music.wav', wav(held, { tag: 1, rate: HOLD_RATE }), `${HOLD_SECONDS}s  ${HOLD_RATE} Hz mono PCM`);
