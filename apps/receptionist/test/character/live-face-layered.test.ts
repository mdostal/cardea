// The 2D face from layers (PANT-3430): one driver, the same control names as the 3D face, drawn from a test
// character's layer names.
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createFaceDriver, type FaceVoice } from '../../src/character/live-face/driver.js';
import { type LiveFaceKit, layeredFace, liveFaceKitScript } from '../../src/character/live-face/index.js';

// A test character built here: every eye, brow and mouth variant the format names.
const PARTS = {
  eyes: ['open', 'closed', 'wide', 'squint'],
  brows: ['neutral', 'raised', 'furrowed'],
  mouth: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'],
};
const STATES = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];
const SILENT: FaceVoice = { level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
const vowel = (shape: 'aa' | 'ih' | 'ou' | 'ee' | 'oh'): FaceVoice => ({
  ...SILENT,
  level: 0.6,
  voiced: true,
  [shape]: 0.9,
});

describe('2D layered face (PANT-3430)', () => {
  it('closes the eyes fully in a blink and opens them again', () => {
    const driver = createFaceDriver(7);
    const seen = new Set<string | undefined>();
    let closedWeight = 0;
    for (let t = 0; t <= 6000; t += 10) {
      const pose = driver.update(t);
      const frame = layeredFace(pose, PARTS);
      seen.add(frame.eyes);
      if (frame.eyes === 'closed') closedWeight = Math.max(closedWeight, pose.weights.blink ?? 0);
    }
    expect(seen).toContain('closed');
    expect(seen).toContain('open');
    expect(closedWeight).toBe(1);
  });

  it('draws five different mouths for the five mouth shapes', () => {
    const mouths = (['aa', 'ih', 'ou', 'ee', 'oh'] as const).map((shape) => {
      const driver = createFaceDriver(1);
      driver.setState('speaking');
      for (let t = 0; t <= 300; t += 30) {
        driver.setVoice(vowel(shape), t);
        driver.update(t);
      }
      return layeredFace(driver.update(300), PARTS).mouth;
    });
    expect(mouths).toEqual(['D', 'C', 'F', 'B', 'E']);
    expect(new Set(mouths).size).toBe(5);
  });

  it('shuts the mouth within 150 ms of an interruption', () => {
    const driver = createFaceDriver(2);
    driver.setState('speaking');
    let t = 0;
    for (; t <= 500; t += 33) {
      driver.setVoice(vowel('aa'), t);
      driver.update(t);
    }
    expect(layeredFace(driver.update(t), PARTS).mouth).toBe('D');
    // Cut off: the page hears silence from here.
    const cut = t;
    let shutAt: number | undefined;
    for (; t <= cut + 400; t += 10) {
      if ((t - cut) % 30 === 0) driver.setVoice(SILENT, t);
      if (layeredFace(driver.update(t), PARTS).mouth === 'X' && shutAt === undefined) shutAt = t - cut;
    }
    expect(shutAt).toBeDefined();
    expect(shutAt).toBeLessThanOrEqual(150);
  });

  it('shuts the mouth when the voice readings stop altogether', () => {
    const driver = createFaceDriver(2);
    driver.setState('speaking');
    for (let t = 0; t <= 300; t += 33) {
      driver.setVoice(vowel('oh'), t);
      driver.update(t);
    }
    // No reading at all after 297 ms; the last one goes stale at 150 ms.
    expect(layeredFace(driver.update(297 + 150 + 60), PARTS).mouth).toBe('X');
  });

  it('gives each conversation state its own look', () => {
    const looks = STATES.map((state) => {
      const driver = createFaceDriver(5);
      driver.setState(state);
      // Hold the eyes open and the gaze still: take the frame between blinks, through a pose without them.
      let pose = driver.update(0);
      for (let t = 0; t <= 1000; t += 20) {
        if (state === 'speaking') driver.setVoice(vowel('aa'), t);
        pose = driver.update(t);
      }
      const still = { ...pose, weights: { ...pose.weights, blink: 0 } };
      const frame = layeredFace(still, PARTS);
      return `${frame.eyes}/${frame.brows}/${frame.mouth}/tilt ${Math.round(frame.head.roll / 2)}`;
    });
    expect(new Set(looks).size).toBe(STATES.length);
    expect(Object.fromEntries(STATES.map((s, i) => [s, looks[i]?.split('/tilt')[0]]))).toEqual({
      idle: 'open/neutral/X',
      listening: 'wide/neutral/X',
      thinking: 'open/furrowed/X',
      speaking: 'open/neutral/D',
      pleased: 'squint/raised/X',
      sorry: 'open/raised/X',
      confused: 'wide/raised/X',
      goodbye: 'squint/neutral/X',
    });
  });

  it('falls back to the nearest variant the character has', () => {
    const pose = (weights: Record<string, number>) => ({ weights, yaw: 0, pitch: 0, roll: 0 });
    const few = { eyes: ['open'], brows: ['neutral'], mouth: ['A', 'D'] };
    expect(layeredFace(pose({ blink: 1, ee: 0.9 }), few)).toMatchObject({ eyes: 'open', brows: 'neutral', mouth: 'D' });
    expect(layeredFace(pose({}), few).mouth).toBe('A');
    expect(layeredFace(pose({ ou: 0.9 }), { mouth: ['A', 'E', 'X'] }).mouth).toBe('E');
    expect(layeredFace(pose({}), {})).toMatchObject({ eyes: undefined, brows: undefined, mouth: undefined });
  });

  it('moves the head and eyes with the pose, and holds them still for reduced motion', () => {
    const pose = { weights: { lookRight: 1, lookUp: 0.5, blink: 1, smile: 0.9 }, yaw: 10, pitch: 5, roll: 4 };
    const moving = layeredFace(pose, PARTS);
    expect(moving.head.x).toBeGreaterThan(0);
    expect(moving.head.y).toBeLessThan(0);
    expect(moving.head.roll).toBe(-4);
    // The face's own right is the viewer's left.
    expect(moving.gaze.x).toBeLessThan(0);
    expect(moving.gaze.y).toBeLessThan(0);
    expect(moving.eyes).toBe('closed');
    const still = layeredFace(pose, PARTS, true);
    expect(still.head).toEqual({ x: 0, y: 0, roll: 0 });
    expect(still.gaze).toEqual({ x: 0, y: 0 });
    // The expression stays: a broad smile still squints, but no blink.
    expect(still.eyes).toBe('squint');
  });

  it('turns the eyes against the head, so they stay on the viewer', () => {
    const driver = createFaceDriver(3);
    driver.setState('listening');
    let against = 0;
    let along = 0;
    for (let t = 0; t <= 60_000; t += 33) {
      const pose = driver.update(t);
      const { head, gaze } = layeredFace(pose, PARTS);
      if (Math.abs(pose.yaw) < 6) continue;
      if (Math.sign(head.x) === -Math.sign(gaze.x)) against += 1;
      else along += 1;
    }
    expect(against).toBeGreaterThan(100);
    expect(against).toBeGreaterThan(along * 4);
  });

  it('runs inside the Meet page kit with nothing from the module around it', () => {
    const window: Record<string, unknown> = {};
    window.top = window;
    runInNewContext(liveFaceKitScript(), { window, location: { origin: 'https://meet.google.com' }, atob, Math });
    const kit = window.cardeaLiveFaceKit as LiveFaceKit;
    const driver = kit.createFaceDriver(1);
    driver.setState('pleased');
    driver.update(0);
    expect(kit.layeredFace(driver.update(400), PARTS)).toMatchObject({ eyes: 'squint', brows: 'raised', mouth: 'X' });
  });
});
