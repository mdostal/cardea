import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { bindControls, type FaceControl } from '../../src/character/live-face/controls.js';
import { createFaceDriver, type FacePose, type FaceVoice } from '../../src/character/live-face/driver.js';
import { type LiveFaceKit, liveFaceKitScript } from '../../src/character/live-face/index.js';
import { readFaceModel } from '../../src/character/live-face/model.js';
import { createVoiceAnalyser, phonemeVisemes, type VoiceFrame } from '../../src/character/live-face/voice.js';
import { faceModelBytes } from '../support/face-model.js';
import { VOWELS, vowel } from '../support/vowels.js';

// PANT-3422: mouth shapes from the voice itself, expression blends, stress, gaze and blinks.

const SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;
type Shape = (typeof SHAPES)[number];

/** White noise from a fixed seed, `amplitude` peak. */
function noise(length: number, amplitude: number, seed = 7) {
  let state = seed;
  return Float32Array.from({ length }, () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state / 4294967296 - 0.5) * 2 * amplitude;
  });
}

const top = (frame: Pick<VoiceFrame, Shape>) =>
  SHAPES.reduce((best, shape) => (frame[shape] > frame[best] ? shape : best), SHAPES[0]);
const window = (rate: number) => Math.round((2048 * rate) / 48000);

describe('reading mouth shapes from the voice (PANT-3422)', () => {
  for (const rate of [48000, 24000, 16000]) {
    for (const [f0, scale] of [
      [110, 1],
      [210, 1.15],
    ] as const) {
      it(`picks the shape of each synthetic vowel at ${rate} Hz, pitch ${f0} Hz`, () => {
        for (const shape of SHAPES) {
          const frame = createVoiceAnalyser().analyse(
            vowel(VOWELS[shape], f0, rate, 0.1, scale).subarray(0, window(rate)),
            rate,
          );
          expect(frame.voiced, shape).toBe(true);
          expect(top(frame), `${shape} read as F1 ${frame.f1} F2 ${frame.f2}`).toBe(shape);
          expect(frame.closed).toBeLessThan(0.5);
        }
      });
    }
  }

  it('reads silence as a closed mouth, and noise or breath as not voiced', () => {
    const analyser = createVoiceAnalyser();
    const silence = analyser.analyse(new Float32Array(2048), 48000);
    expect(silence).toMatchObject({ voiced: false, level: 0, closed: 1, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
    for (const amplitude of [0.01, 0.05, 0.2]) {
      const frame = analyser.analyse(noise(2048, amplitude), 48000);
      expect(frame.voiced, `noise at ${amplitude}`).toBe(false);
      expect(frame.closed, `noise at ${amplitude}`).toBe(1);
    }
  });

  it('tells a hum behind shut lips and a hiss from a vowel (PANT-4773)', () => {
    for (const rate of [48000, 24000]) {
      const n = window(rate);
      const hum = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 190 * i) / rate) * 0.08);
      const loud = vowel(VOWELS.aa, 190, rate, 0.1).subarray(0, n);
      const analyser = createVoiceAnalyser();
      expect(analyser.analyse(loud, rate).pressed, `vowel at ${rate}`).toBeLessThan(0.1);
      expect(analyser.analyse(hum, rate).pressed, `hum after it at ${rate}`).toBeGreaterThan(0.8);
      // As loud as the voice has been, a hum is a vowel such as "oo".
      expect(createVoiceAnalyser().analyse(hum, rate).pressed, `hum alone at ${rate}`).toBe(0);
      expect(analyser.analyse(noise(n, 0.2), rate).hiss, `noise at ${rate}`).toBeGreaterThan(0.8);
      expect(analyser.analyse(noise(n, 0.01), rate).hiss, `breath at ${rate}`).toBe(0);
      expect(analyser.analyse(loud, rate).hiss ?? 0).toBe(0);
    }
  });

  it('closes as soon as the newest samples are silent, though the window still holds the vowel', () => {
    const sound = vowel(VOWELS.aa, 120, 48000, 0.1);
    const tail = new Float32Array(2048);
    tail.set(sound.subarray(0, 2048 - 720)); // the last 15 ms are silent
    const frame = createVoiceAnalyser().analyse(tail, 48000);
    expect(frame.voiced).toBe(false);
    expect(frame.closed).toBe(1);
  });

  it('turns timed phonemes into the same shapes, never needed', () => {
    expect(top(phonemeVisemes('a'))).toBe('aa');
    expect(top(phonemeVisemes('IY1'))).toBe('ih');
    expect(top(phonemeVisemes('uː'))).toBe('ou');
    expect(top(phonemeVisemes('EH'))).toBe('ee');
    expect(top(phonemeVisemes('ɔ'))).toBe('oh');
    expect(phonemeVisemes('m').closed).toBe(1);
    expect(phonemeVisemes('?').closed).toBe(1);
  });

  it('is in the camera page kit and runs there', () => {
    const window: { cardeaLiveFaceKit?: LiveFaceKit; top?: unknown } = {};
    window.top = window;
    runInNewContext(liveFaceKitScript(), { window, location: { origin: 'https://meet.google.com' }, Math });
    const analyser = window.cardeaLiveFaceKit?.createVoiceAnalyser();
    const frame = analyser?.analyse(vowel(VOWELS.ou, 120, 48000, 0.05).subarray(0, 2048), 48000);
    expect(frame && top(frame)).toBe('ou');
  });
});

/** Plays `sound` into a driver the way the meet page does: a reading every 33 ms, a frame every 67 ms. */
function play(driver: ReturnType<typeof createFaceDriver>, sound: Float32Array, rate: number, from = 0) {
  const analyser = createVoiceAnalyser();
  const size = window(rate);
  const poses: { at: number; pose: FacePose }[] = [];
  const end = (sound.length / rate) * 1000;
  for (let at = from; at <= from + end; at++) {
    if ((at - from) % 33 === 0) {
      const upTo = Math.round(((at - from) / 1000) * rate);
      const chunk = new Float32Array(size);
      chunk.set(sound.subarray(Math.max(0, upTo - size), upTo), size - Math.min(size, upTo));
      driver.setVoice(analyser.analyse(chunk, rate), at);
    }
    if ((at - from) % 67 === 0 || (at - from) % 10 === 0) poses.push({ at, pose: driver.update(at) });
  }
  return poses;
}

// How far an eye turns at full weight, as the driver counts it.
const EYE_DEGREES = 32;

describe('the face driver with the voice (PANT-3422)', () => {
  it('gives each vowel its own mouth, and closes within 80 ms of silence', () => {
    const rate = 48000;
    for (const shape of SHAPES) {
      const sound = new Float32Array(rate);
      sound.set(vowel(VOWELS[shape], 120, rate, 0.5));
      const poses = play(createFaceDriver(3), sound, rate);
      const mid = poses.find((p) => p.at >= 400)?.pose.weights ?? {};
      expect(top(mid as Record<Shape, number>), shape).toBe(shape);
      expect(mid[shape]).toBeGreaterThan(0.3);
      for (const { at, pose } of poses.filter((p) => p.at >= 580)) {
        for (const s of SHAPES) expect(pose.weights[s], `${shape}: ${s} at ${at} ms`).toBeLessThan(0.1);
        expect(pose.weights.jawOpen).toBeLessThan(0.1);
      }
    }
  });

  it('does not chatter on breath or noise between words', () => {
    const rate = 48000;
    const poses = play(createFaceDriver(3), noise(rate / 2, 0.05), rate);
    for (const { pose } of poses) for (const s of SHAPES) expect(pose.weights[s]).toBeLessThan(0.05);
  });

  it('blends an expression change over 200 to 400 ms', () => {
    const driver = createFaceDriver(2);
    driver.setState('idle');
    driver.update(0);
    driver.update(1000);
    driver.setState('pleased');
    const smile = (at: number) => driver.update(at).weights.smile ?? 0;
    const at100 = smile(1100);
    const at200 = smile(1200);
    expect(at100).toBeGreaterThan(0.12);
    expect(at200).toBeLessThan(0.85);
    expect(at100).toBeLessThan(at200);
    expect(smile(1400)).toBeCloseTo(0.85, 5);
  });

  it('smiles once as it appears, then rests neutral in every pause (PANT-4681)', () => {
    const driver = createFaceDriver(5);
    const voice: FaceVoice = { level: 0.4, voiced: true, aa: 0.5, ih: 0, ou: 0, ee: 0, oh: 0 };
    const silent: FaceVoice = { level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    let opening = 0;
    for (let at = 0; at <= 1500; at += 33) opening = Math.max(opening, driver.update(at).weights.smile ?? 0);
    expect(opening).toBeGreaterThan(0.5);
    expect(driver.update(1500).weights.smile).toBe(0);
    let at = 1500;
    for (const state of ['listening', 'thinking', 'speaking', 'idle', 'speaking']) {
      driver.setState(state);
      // A second of voice while it speaks, then a pause: no state rests in a smile.
      for (let i = 0; i < 60; i++) {
        at += 33;
        driver.setVoice(state === 'speaking' && i < 30 ? voice : silent, at);
        const pose = driver.update(at);
        expect(pose.weights.smile).toBe(0);
        expect(pose.weights.frown).toBe(0);
      }
    }
    driver.setState('pleased');
    driver.update(at + 400);
    expect(driver.update(at + 800).weights.smile).toBeGreaterThan(0.8);
    driver.setState('listening');
    driver.update(at + 900);
    expect(driver.update(at + 1300).weights.smile).toBe(0);
  });

  it('ends a smile with the normal blend when the state changes under it', () => {
    const smileAfter = (steps: [string, number][], voice?: FaceVoice) => {
      const driver = createFaceDriver(5);
      let at = 0;
      let before = driver.update(at).weights;
      for (const [state, ms] of steps) {
        driver.setState(state);
        for (const end = at + ms; at < end; ) {
          at += 10;
          if (voice) driver.setVoice(voice, at);
          const { weights } = driver.update(at);
          for (const control of ['smile', 'frown'])
            expect(Math.abs((weights[control] ?? 0) - (before[control] ?? 0)), `${state} at ${at}`).toBeLessThan(0.08);
          before = weights;
        }
      }
      return before.smile ?? 0;
    };
    const voice: FaceVoice = { level: 0.4, voiced: true, aa: 0.5, ih: 0, ou: 0, ee: 0, oh: 0 };
    for (const next of ['sorry', 'listening', 'thinking', 'confused']) {
      // The opening smile, at its height.
      expect(smileAfter([['idle', 500]])).toBeGreaterThan(0.5);
      expect(
        smileAfter([
          ['idle', 500],
          [next, 310],
        ]),
        next,
      ).toBe(0);
      // The smile left from a mood, with and without a voice.
      for (const said of [undefined, voice]) {
        expect(
          smileAfter(
            [
              ['pleased', 700],
              ['speaking', 200],
              [next, 310],
            ],
            said,
          ),
          next,
        ).toBe(0);
      }
    }
    // A face that first appears sorry does not smile over it.
    const sorry = createFaceDriver(5);
    sorry.setState('sorry');
    for (let at = 0; at < 1500; at += 33) expect(sorry.update(at).weights.smile).toBe(0);
  });

  it('eases a mood smile down as it starts to speak, without a dip', () => {
    for (const mood of ['pleased', 'goodbye']) {
      const driver = createFaceDriver(5);
      driver.setState(mood);
      for (let at = 0; at <= 2000; at += 33) driver.update(at);
      let before = driver.update(2000).weights.smile ?? 0;
      expect(before).toBeGreaterThan(0.7);
      driver.setState('speaking');
      for (let at = 2020; at <= 4000; at += 20) {
        const smile = driver.update(at).weights.smile ?? 0;
        expect(smile, `${mood} at ${at}`).toBeLessThanOrEqual(before);
        if (at <= 2300) expect(smile).toBeGreaterThan(0.6);
        before = smile;
      }
      expect(before).toBe(0);
    }
  });

  it('takes a stress reading that is not a number as none', () => {
    const driver = createFaceDriver(5);
    driver.setState('speaking');
    for (let at = 0; at < 600; at += 33) {
      driver.setVoice({ level: 0.4, voiced: true, aa: 0.4, ih: 0, ou: 0, ee: 0, oh: 0, stress: Number.NaN }, at);
      const pose = driver.update(at);
      for (const value of [pose.yaw, pose.pitch, pose.roll, ...Object.values(pose.weights)])
        expect(Number.isFinite(value)).toBe(true);
    }
  });

  it('keeps a trace of the expression while speaking, and a smile only for a moment', () => {
    const run = (before: string): Record<string, number> & { smiled: number } => {
      const driver = createFaceDriver(4);
      driver.setState(before);
      driver.update(0);
      driver.update(500);
      driver.setState('speaking');
      const voice: FaceVoice = { level: 0.4, voiced: true, aa: 0.5, ih: 0, ou: 0, ee: 0, oh: 0 };
      let pose = driver.update(500);
      let smile = 0;
      for (let at = 533; at < 3000; at += 33) {
        driver.setVoice(voice, at);
        pose = driver.update(at);
        if (at > 700) smile = Math.max(smile, pose.weights.smile ?? 0);
      }
      return { ...pose.weights, smiled: smile };
    };
    const plain = run('idle');
    const pleased = run('pleased');
    const sorry = run('sorry');
    expect(pleased.smiled).toBeGreaterThan(0.2);
    expect(pleased.smile).toBe(0);
    expect(pleased.browUp ?? 0).toBeGreaterThan(plain.browUp ?? 0);
    expect(sorry.frown ?? 0).toBeGreaterThan(0.1);
    expect(plain.frown ?? 0).toBe(0);
    // The trace is a trace: the mouth still speaks.
    expect(pleased.aa ?? 0).toBeGreaterThan(0.3);
  });

  it('lifts the brows and dips the head with stress in the voice', () => {
    const run = (stress: number) => {
      const driver = createFaceDriver(5);
      driver.setState('speaking');
      let pose = driver.update(0);
      for (let at = 33; at < 1200; at += 33) {
        driver.setVoice({ level: 0.4, voiced: true, aa: 0.4, ih: 0, ou: 0, ee: 0, oh: 0, stress }, at);
        pose = driver.update(at);
      }
      return pose;
    };
    const calm = run(0);
    const stressed = run(1);
    expect((stressed.weights.browUp ?? 0) - (calm.weights.browUp ?? 0)).toBeGreaterThan(0.15);
    expect(stressed.pitch).toBeLessThan(calm.pitch - 1.5);
  });

  // A recorded conversation: states as the receptionist moves through them, and voice readings as it speaks.
  const recording: ({ at: number; state: string } | { at: number; voice: FaceVoice } | { at: number })[] = [
    { at: 0, state: 'listening' },
    ...Array.from({ length: 40 }, (_, i) => ({ at: 67 * i })),
    { at: 2700, state: 'thinking' },
    { at: 3400, state: 'speaking' },
    ...Array.from({ length: 60 }, (_, i) => {
      const shape = SHAPES[Math.floor(i / 6) % 5] ?? 'aa';
      const voiced = i % 15 < 12;
      return {
        at: 3400 + 33 * i,
        voice: { level: voiced ? 0.3 : 0, voiced, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, [shape]: voiced ? 0.6 : 0 },
      };
    }),
    { at: 5400, state: 'pleased' },
    ...Array.from({ length: 60 }, (_, i) => ({ at: 3400 + 67 * i })),
  ];
  const replay = (seed: number) => {
    const driver = createFaceDriver(seed);
    const poses: FacePose[] = [];
    for (const event of [...recording].sort((a, b) => a.at - b.at)) {
      if ('state' in event) driver.setState(event.state);
      else if ('voice' in event) driver.setVoice(event.voice, event.at);
      else poses.push(driver.update(event.at));
    }
    return poses;
  };

  it('gives the same poses for a recorded sequence with the same seed', () => {
    const first = replay(11);
    expect(replay(11)).toEqual(first);
    expect(replay(12)).not.toEqual(first);
  });

  it('blinks or looks away at the end of a phrase more often than in the middle of one', () => {
    const moved = (seed: number, phraseEnds: boolean) => {
      const driver = createFaceDriver(seed);
      driver.setState('speaking');
      const voice: FaceVoice = { level: 0.3, voiced: true, aa: 0.5, ih: 0, ou: 0, ee: 0, oh: 0 };
      const quiet: FaceVoice = { level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      let before: FacePose | undefined;
      let changed = false;
      for (let at = 0; at <= 1800; at += 10) {
        if (at % 30 === 0) driver.setVoice(phraseEnds && at > 1200 ? quiet : voice, at);
        const pose = driver.update(at);
        if (at === 1200) before = pose;
        if (at > 1380 && at <= 1700 && before) {
          // Where it looks, not how the eyes sit in the head: they turn against the head to stay on the viewer.
          const x = (p: FacePose) => (p.weights.lookRight ?? 0) - (p.weights.lookLeft ?? 0) - p.yaw / EYE_DEGREES;
          const y = (p: FacePose) => (p.weights.lookUp ?? 0) - (p.weights.lookDown ?? 0) + p.pitch / EYE_DEGREES;
          const gaze = Math.abs(x(pose) - x(before)) > 0.15 || Math.abs(y(pose) - y(before)) > 0.15;
          if ((pose.weights.blink ?? 0) > 0.3 || gaze) changed = true;
        }
      }
      return changed;
    };
    const seeds = Array.from({ length: 60 }, (_, i) => i + 1);
    const atEnds = seeds.filter((seed) => moved(seed, true)).length;
    const midway = seeds.filter((seed) => moved(seed, false)).length;
    expect(atEnds).toBeGreaterThan(seeds.length * 0.6);
    expect(atEnds).toBeGreaterThan(midway * 1.5);
  });
});

describe('mouth and gaze controls by name (PANT-3422)', () => {
  const read = (bytes: Uint8Array) => {
    const result = readFaceModel(bytes);
    if (!result.ok) throw new Error(result.reason);
    return result.model;
  };

  it('binds ARKit names', () => {
    const morphs = [
      'jawOpen',
      'mouthFunnel',
      'mouthPucker',
      'mouthSmileLeft',
      'mouthSmileRight',
      'mouthStretchLeft',
      'mouthStretchRight',
      'mouthLowerDownLeft',
      'mouthLowerDownRight',
      'eyeLookOutLeft',
      'eyeLookInRight',
      'eyeLookUpLeft',
      'eyeLookUpRight',
    ];
    const controls = bindControls(read(faceModelBytes({ morphs })));
    for (const control of [...SHAPES, 'lookLeft', 'lookUp'] as FaceControl[])
      expect(controls[control], control).toBeDefined();
    expect(controls.ou?.map((b) => morphs[b.morph])).toContain('mouthPucker');
    expect(controls.lookLeft?.map((b) => morphs[b.morph]).sort()).toEqual(['eyeLookInRight', 'eyeLookOutLeft']);
  });

  it('binds the OpenXR names of the GNM test head', () => {
    const controls = bindControls(read(faceModelBytes()));
    expect(controls.aa).toBeDefined();
    expect(controls.ou).toBeDefined();
  });

  it('binds VRoid and VRChat names', () => {
    const vroid = bindControls(
      read(faceModelBytes({ morphs: ['Fcl_MTH_A', 'Fcl_MTH_I', 'Fcl_MTH_U', 'Fcl_MTH_E', 'Fcl_MTH_O'] })),
    );
    const vrchat = bindControls(
      read(faceModelBytes({ morphs: ['vrc.v_aa', 'vrc.v_ih', 'vrc.v_ou', 'vrc.v_e', 'vrc.v_oh'] })),
    );
    SHAPES.forEach((shape, i) => {
      expect(vroid[shape], `VRoid ${shape}`).toEqual([{ morph: i, weight: 1 }]);
      expect(vrchat[shape], `VRChat ${shape}`).toEqual([{ morph: i, weight: 1 }]);
    });
  });

  it('binds the VRM 1.0 and 0.x presets', () => {
    expect(bindControls(read(faceModelBytes({ vrm: 1 }))).aa).toEqual([{ morph: 0, weight: 1 }]);
    expect(bindControls(read(faceModelBytes({ vrm: 0 }))).aa).toEqual([{ morph: 0, weight: 1 }]);
  });

  it('leaves a jaw-only model on jawOpen', () => {
    const controls = bindControls(read(faceModelBytes({ morphs: ['jaw_drop'] })));
    expect(controls.aa).toBeUndefined();
    expect(controls.jawOpen).toBeDefined();
  });
});
