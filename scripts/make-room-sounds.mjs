#!/usr/bin/env node
// Makes the room sound clips that ship with Cardea (D79). Every sample is computed here from a
// seeded random generator and plain arithmetic: no recording, no sample library and no outside
// audio goes in, so the clips are the project's own work under the project's licence (see the
// NOTICE next to them). Running it again writes the same files.
//
// Usage: node scripts/make-room-sounds.mjs [out-dir]
//   default out-dir: apps/receptionist/src/room-sound/clips
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 16000;
const SECONDS = 6;
const N = RATE * SECONDS;
const TAU = Math.PI * 2;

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

/** A band-pass, low-pass or high-pass biquad (RBJ cookbook) whose centre can be moved as it runs. */
function biquad(kind, hz, q) {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const tune = (f, quality = q) => {
    const w = (TAU * Math.min(f, RATE * 0.45)) / RATE;
    const alpha = Math.sin(w) / (2 * quality);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    if (kind === 'band') {
      b0 = alpha / a0;
      b1 = 0;
      b2 = -alpha / a0;
    } else if (kind === 'low') {
      b0 = (1 - cos) / 2 / a0;
      b1 = (1 - cos) / a0;
      b2 = b0;
    } else {
      b0 = (1 + cos) / 2 / a0;
      b1 = -(1 + cos) / a0;
      b2 = b0;
    }
    a1 = (-2 * cos) / a0;
    a2 = (1 - alpha) / a0;
  };
  tune(hz);
  return {
    tune,
    run(x) {
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      return y;
    },
  };
}

/** Noise through a filter, as its own track. */
function filteredNoise(rng, kind, hz, q) {
  const filter = biquad(kind, hz, q);
  const out = new Float64Array(N);
  // Run in before the clip starts, so the filter has settled at sample 0.
  for (let i = 0; i < 2000; i += 1) filter.run(rng() * 2 - 1);
  for (let i = 0; i < N; i += 1) out[i] = filter.run(rng() * 2 - 1);
  return out;
}

const rms = (track) => {
  let sum = 0;
  for (let i = 0; i < track.length; i += 1) sum += track[i] * track[i];
  return Math.sqrt(sum / track.length) || 1;
};

/** Adds `track` to `into` at an RMS level relative to 1. */
function add(into, track, level) {
  const gain = level / rms(track);
  for (let i = 0; i < N; i += 1) into[i] += track[i] * gain;
}

// The mouth shapes a talker moves between: three resonances each, in Hz. They are the textbook
// ranges of open, mid and closed vowels, used only to make noise sound like far-off speech; no
// word is ever formed.
const SHAPES = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [300, 870, 2240],
  [530, 1840, 2480],
  [570, 840, 2410],
  [440, 1020, 2240],
  [660, 1720, 2410],
];

/**
 * One far-off talker: a buzzing source at a wandering pitch through three moving resonances, in
 * syllables grouped into phrases with pauses. It is babble by construction: unintelligible.
 */
function talker(rng, { pitch, far }) {
  const out = new Float64Array(N);
  const bands = [biquad('band', 500, 6), biquad('band', 1500, 8), biquad('band', 2500, 9)];
  const distance = biquad('low', far, 0.7);
  const hiss = biquad('high', 3500, 0.7);
  let phase = rng();
  let at = -Math.floor(between(rng, 0, 1.2) * RATE);
  let from = SHAPES[Math.floor(rng() * SHAPES.length)];
  let f0 = pitch;
  while (at < N) {
    // A phrase: a handful of syllables, then a pause to listen or breathe.
    const syllables = 3 + Math.floor(rng() * 8);
    const loud = between(rng, 0.6, 1);
    for (let s = 0; s < syllables && at < N; s += 1) {
      const length = Math.floor(between(rng, 0.11, 0.24) * RATE);
      const to = SHAPES[Math.floor(rng() * SHAPES.length)];
      const target = pitch * between(rng, 0.85, 1.25) * (1 - (s / syllables) * 0.15);
      const consonant = rng() < 0.3;
      for (let i = 0; i < length; i += 1, at += 1) {
        if (at < 0 || at >= N) continue;
        const part = i / length;
        if (i % 64 === 0) {
          for (let b = 0; b < 3; b += 1) bands[b].tune(from[b] + (to[b] - from[b]) * part);
        }
        f0 += (target - f0) * 0.0008;
        phase += f0 / RATE;
        if (phase >= 1) phase -= 1;
        // A soft sawtooth: bright enough to carry the resonances.
        const source = (2 * phase - 1) * 0.6 + (rng() * 2 - 1) * 0.05;
        const voiced = bands[0].run(source) + bands[1].run(source) * 0.5 + bands[2].run(source) * 0.25;
        const envelope = Math.sin(Math.PI * part) ** 0.7;
        const burst = consonant && part < 0.18 ? hiss.run(rng() * 2 - 1) * 0.25 * (1 - part / 0.18) : 0;
        out[at] = distance.run((voiced * envelope + burst) * loud);
      }
      from = to;
      at += Math.floor(between(rng, 0, 0.04) * RATE);
    }
    at += Math.floor(between(rng, 0.25, 1.3) * RATE);
  }
  return out;
}

/** A crowd: `count` talkers, some nearer than others, with a short slap of room on top. */
function chatter(rng, count, { far = 2600, spread = 0.6 } = {}) {
  const out = new Float64Array(N);
  for (let t = 0; t < count; t += 1) {
    const pitch = rng() < 0.5 ? between(rng, 95, 140) : between(rng, 170, 240);
    const voice = talker(rng, { pitch, far: far * between(rng, 0.6, 1.1) });
    add(out, voice, 1 - spread * rng());
  }
  // One early reflection and a short tail, so the voices sit in a room and not at the ear.
  const delays = [Math.floor(0.023 * RATE), Math.floor(0.041 * RATE), Math.floor(0.067 * RATE)];
  const wet = new Float64Array(N);
  for (let i = 0; i < N; i += 1) {
    let sum = out[i];
    for (let d = 0; d < delays.length; d += 1) {
      const back = i - delays[d];
      if (back >= 0) sum += wet[back] * 0.22;
    }
    wet[i] = sum;
  }
  return wet;
}

/** Short events (a cup, a key) laid at seeded times. `make(rng)` returns one event's samples. */
function scatter(rng, count, make) {
  const out = new Float64Array(N);
  for (let e = 0; e < count; e += 1) {
    const event = make(rng);
    const start = Math.floor(between(rng, 0.2, SECONDS - 0.6) * RATE);
    for (let i = 0; i < event.length && start + i < N; i += 1) out[start + i] += event[i];
  }
  return out;
}

/** A cup set down on a saucer: two ringing partials that die in a few hundredths of a second. */
function clink(rng) {
  const hz = between(rng, 2100, 3600);
  const length = Math.floor(0.12 * RATE);
  const loud = between(rng, 0.4, 1);
  return Float64Array.from({ length }, (_, i) => {
    const t = i / RATE;
    return loud * Math.exp(-t * 55) * (Math.sin(TAU * hz * t) + 0.5 * Math.sin(TAU * hz * 1.52 * t));
  });
}

/** A run of key presses: clicks a few milliseconds long, at a typing rhythm. */
function typing(rng) {
  const keys = 4 + Math.floor(rng() * 9);
  const out = new Float64Array(Math.floor(keys * 0.2 * RATE));
  const body = biquad('band', between(rng, 1800, 2600), 2);
  let at = 0;
  for (let k = 0; k < keys; k += 1) {
    const loud = between(rng, 0.5, 1);
    const length = Math.floor(0.012 * RATE);
    for (let i = 0; i < length && at + i < out.length; i += 1) {
      out[at + i] += loud * body.run(rng() * 2 - 1) * Math.exp(-i / (0.003 * RATE));
    }
    at += Math.floor(between(rng, 0.09, 0.19) * RATE);
  }
  return out;
}

/** A desk phone some desks away: a soft two-tone trill, twice. */
function trill(rng) {
  const low = between(rng, 900, 1000);
  const length = Math.floor(1.1 * RATE);
  return Float64Array.from({ length }, (_, i) => {
    const t = i / RATE;
    const ringing = t % 0.6 < 0.4 ? 1 : 0;
    const which = Math.floor(t * 20) % 2 === 0 ? low : low * 1.28;
    const edge = Math.min(1, (t % 0.6) * 60) * Math.min(1, Math.max(0, (0.4 - (t % 0.6)) * 60));
    return 0.5 * ringing * edge * Math.sin(TAU * which * t);
  });
}

const CLIPS = {
  // A fan turning and a computer running: steady air, a faint mains hum, a thin whir.
  home(rng) {
    const out = new Float64Array(N);
    const air = filteredNoise(rng, 'low', 420, 0.7);
    for (let i = 0; i < N; i += 1) air[i] *= 1 + 0.06 * Math.sin((TAU * 11.5 * i) / RATE);
    add(out, air, 1);
    add(out, filteredNoise(rng, 'band', 1900, 5), 0.1);
    add(out, filteredNoise(rng, 'high', 4000, 0.7), 0.035);
    const hum = Float64Array.from({ length: N }, (_, i) => {
      const t = i / RATE;
      return Math.sin(TAU * 100 * t) + 0.4 * Math.sin(TAU * 200 * t + 0.6) + 0.15 * Math.sin(TAU * 300 * t + 1.1);
    });
    add(out, hum, 0.16);
    return out;
  },
  // A few tables talking, cups now and then, the room's own murmur.
  coffee_shop(rng) {
    const out = new Float64Array(N);
    add(out, chatter(rng, 5, { far: 2400 }), 1);
    add(out, filteredNoise(rng, 'low', 500, 0.7), 0.3);
    add(out, scatter(rng, 4, clink), 0.16);
    return out;
  },
  // A road outside a closed window: a low rumble and two cars passing.
  traffic(rng) {
    const out = new Float64Array(N);
    add(out, filteredNoise(rng, 'low', 140, 0.7), 1);
    const passes = [
      { at: between(rng, 1.2, 2), width: between(rng, 0.7, 1), hz: between(rng, 380, 520) },
      { at: between(rng, 3.8, 4.6), width: between(rng, 0.8, 1.2), hz: between(rng, 300, 430) },
    ];
    const cars = new Float64Array(N);
    for (const pass of passes) {
      const body = biquad('band', pass.hz, 1.2);
      const tyres = biquad('high', 1800, 0.7);
      for (let i = 0; i < N; i += 1) {
        const away = (i / RATE - pass.at) / pass.width;
        const near = Math.exp(-away * away);
        // The pitch falls a little as the car goes by.
        if (i % 128 === 0) body.tune(pass.hz * (1 - 0.08 * Math.tanh(away)));
        const noise = rng() * 2 - 1;
        cars[i] += near * (body.run(noise) + 0.1 * near * tyres.run(noise));
      }
    }
    add(out, cars, 0.8);
    return out;
  },
  // Four slow chords on a soft pad with a few bell-like notes above. Written here; not a tune
  // anyone else wrote.
  music(rng) {
    const out = new Float64Array(N);
    const chords = [
      [130.81, 196.0, 246.94, 329.63],
      [110.0, 164.81, 261.63, 329.63],
      [87.31, 174.61, 220.0, 261.63],
      [98.0, 146.83, 246.94, 293.66],
    ];
    const bar = SECONDS / chords.length;
    chords.forEach((chord, c) => {
      const start = c * bar;
      for (const hz of chord) {
        const drift = between(rng, 0.997, 1.003);
        const shift = rng() * TAU;
        for (let i = 0; i < N; i += 1) {
          // Each chord swells in, holds and lets go into the next; the last one wraps to the first.
          let t = i / RATE - start;
          if (t < -bar) t += SECONDS;
          if (t > SECONDS - bar) t -= SECONDS;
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
  },
  // A few colleagues talking across the room, someone typing, the air handling.
  office(rng) {
    const out = new Float64Array(N);
    add(out, filteredNoise(rng, 'low', 300, 0.7), 1);
    add(out, chatter(rng, 3, { far: 1800, spread: 0.7 }), 0.7);
    add(out, scatter(rng, 5, typing), 0.22);
    return out;
  },
  // A floor of people on calls: many voices at once, keys, a phone a few desks away.
  call_centre(rng) {
    const out = new Float64Array(N);
    add(out, chatter(rng, 14, { far: 2800, spread: 0.5 }), 1);
    add(out, filteredNoise(rng, 'low', 400, 0.7), 0.25);
    add(out, scatter(rng, 8, typing), 0.14);
    add(out, scatter(rng, 1, trill), 0.07);
    return out;
  },
};

function wav(samples) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) out.writeInt16LE(samples[i], 44 + i * 2);
  return out;
}

const outDir = process.argv[2] ?? fileURLToPath(new URL('../apps/receptionist/src/room-sound/clips', import.meta.url));
mkdirSync(outDir, { recursive: true });
Object.entries(CLIPS).forEach(([kind, make], index) => {
  const track = make(seeded(7900 + index));
  // Stored at -26 dBFS RMS with the peaks rounded off; the mixer sets the level a call hears.
  const gain = (32768 * 10 ** (-26 / 20)) / rms(track);
  const samples = Int16Array.from(track, (x) => Math.round(Math.tanh((x * gain) / 20000) * 20000));
  writeFileSync(join(outDir, `${kind}.wav`), wav(samples));
  console.log(`${kind}.wav  ${SECONDS}s  ${RATE} Hz mono  ${44 + samples.length * 2} bytes`);
});
