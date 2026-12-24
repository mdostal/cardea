// @vitest-environment node
// PANT-3421: what moves the character's 3D face. Each state eases into its own expression, the mouth follows
// the loudness of what is playing and shuts within 150 ms of the sound stopping, the arms hang down, and
// reduced motion keeps only the expression, the blink and the mouth.
import { describe, expect, it } from 'vitest';
import {
  ARMS_DOWN,
  createFaceMotion,
  expressionsFor,
  FACE_STATES,
  faceState,
  headFor,
  speechLevel,
} from '../../src/face/motion';

describe('state to expression', () => {
  it('gives each state its own mood weights', () => {
    expect(expressionsFor('idle')).toEqual({ happy: 0.12, sad: 0, surprised: 0, angry: 0, relaxed: 0 });
    expect(expressionsFor('pleased').happy).toBe(0.85);
    expect(expressionsFor('sorry').sad).toBe(0.5);
    expect(expressionsFor('sorry').surprised).toBeCloseTo(0.225, 5);
    expect(expressionsFor('thinking').angry).toBeCloseTo(0.21, 5);
    expect(expressionsFor('confused').surprised).toBeCloseTo(0.3, 5);
    expect(expressionsFor('listening').surprised).toBeCloseTo(0.125, 5);
    const seen = new Set(FACE_STATES.map((state) => JSON.stringify(expressionsFor(state))));
    expect(seen.size).toBe(FACE_STATES.length);
  });

  it('treats a state this page does not know as idle', () => {
    expect(faceState('dancing')).toBe('idle');
    expect(faceState(undefined)).toBe('idle');
    expect(expressionsFor('dancing')).toEqual(expressionsFor('idle'));
    expect(headFor('thinking')).toEqual({ yaw: -8, pitch: -5, roll: 5 });
  });

  it('eases into the new state in a few hundred milliseconds', () => {
    const motion = createFaceMotion();
    motion.update(0);
    motion.setState('pleased');
    let frame = motion.update(16);
    expect(frame.expressions.happy).toBeLessThan(0.3);
    for (let t = 32; t <= 1200; t += 16) frame = motion.update(t);
    expect(frame.expressions.happy).toBeCloseTo(0.85, 2);
    expect(motion.state).toBe('pleased');
  });
});

describe('the mouth', () => {
  it('opens with the sound and shuts within 150 ms of it stopping', () => {
    const motion = createFaceMotion();
    motion.setState('speaking');
    let t = 0;
    motion.update(t);
    motion.setLevel(0.6);
    let frame = motion.update(t);
    for (; t <= 500; t += 16) frame = motion.update(t);
    expect(frame.mouth).toBeGreaterThan(0.7);
    expect(frame.expressions.aa).toBeGreaterThan(0.5);
    motion.setLevel(0);
    const stopped = t;
    for (; t <= stopped + 150; t += 16) frame = motion.update(t);
    expect(frame.mouth).toBe(0);
    expect(frame.expressions.aa + frame.expressions.ou + frame.expressions.ee).toBe(0);
  });

  it('alternates rounded and wide shapes while speaking', () => {
    const motion = createFaceMotion();
    motion.setLevel(0.5);
    let round = 0;
    let wide = 0;
    for (let t = 0; t <= 2000; t += 16) {
      const frame = motion.update(t);
      round = Math.max(round, frame.expressions.ou);
      wide = Math.max(wide, frame.expressions.ee);
    }
    expect(round).toBeGreaterThan(0.1);
    expect(wide).toBeGreaterThan(0.1);
  });

  it('ignores a loudness that is not a number', () => {
    const motion = createFaceMotion();
    motion.setLevel(Number.NaN);
    expect(motion.update(0).mouth).toBe(0);
  });

  it('a call with no local audio still talks while speaking', () => {
    const levels = Array.from({ length: 100 }, (_, i) => speechLevel(i * 20));
    expect(Math.max(...levels)).toBeGreaterThan(0.3);
    expect(Math.min(...levels)).toBe(0);
  });
});

describe('on its own', () => {
  it('blinks, breathes, glances and keeps the arms down', () => {
    const motion = createFaceMotion({ seed: 7 });
    let blinked = false;
    let breaths = new Set<number>();
    let glanced = false;
    for (let t = 0; t <= 8000; t += 16) {
      const frame = motion.update(t);
      if (frame.expressions.blink > 0.9) blinked = true;
      breaths = breaths.add(Math.round(frame.breath * 10));
      if (Math.abs(frame.gaze.yaw) > 0.5) glanced = true;
      expect(frame.arms.down).toBeGreaterThan(60);
    }
    expect(blinked).toBe(true);
    expect(breaths.size).toBeGreaterThan(3);
    expect(glanced).toBe(true);
  });

  it('nods while listening', () => {
    const motion = createFaceMotion({ seed: 3 });
    motion.setState('listening');
    let deepest = 0;
    for (let t = 0; t <= 6000; t += 16) deepest = Math.max(deepest, motion.update(t).head.pitch);
    // The listening pose leans 3 degrees and a nod adds up to 6 on top.
    expect(deepest).toBeGreaterThan(7);
  });

  it('under reduced motion moves only the expression, the blink and the mouth', () => {
    const motion = createFaceMotion({ reducedMotion: true });
    motion.setState('confused');
    motion.setLevel(0.5);
    let frame = motion.update(0);
    let blinked = false;
    for (let t = 16; t <= 6000; t += 16) {
      frame = motion.update(t);
      if (frame.expressions.blink > 0.9) blinked = true;
      expect(frame.head).toEqual({ yaw: 0, pitch: 0, roll: 0 });
      expect(frame.gaze).toEqual({ yaw: 0, pitch: 0 });
      expect(frame.breath).toBe(0);
      expect(frame.arms.down).toBe(ARMS_DOWN);
    }
    expect(blinked).toBe(true);
    expect(frame.expressions.surprised).toBeCloseTo(0.3, 2);
    expect(frame.mouth).toBeGreaterThan(0.5);
  });
});
