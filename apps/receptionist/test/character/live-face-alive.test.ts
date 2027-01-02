// PANT-4482, PANT-4483: a face that passed its tests and still looked nearly still. These measure how far each part
// travels per second as a viewer would count it, with the voice and without, and that no part is ever held or bent
// too far.
import { describe, expect, it } from 'vitest';
import { createFaceDriver, type FacePose, type FaceVoice } from '../../src/character/live-face/driver.js';

const FRAME = 1000 / 15;
const STATES = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];

/** Speech as the page reads it: four syllables a second in phrases of two seconds, a pause between them. */
function speech(at: number): FaceVoice {
  const quiet = { level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0, stress: 0 };
  if (at % 2500 > 2000) return quiet;
  const open = Math.max(0, Math.sin((at / 250) * Math.PI) ** 2) * 0.7;
  const shape = (['aa', 'ee', 'oh', 'ih', 'ou'] as const)[Math.floor(at / 250) % 5] ?? 'aa';
  return { ...quiet, level: open, voiced: open > 0.05, [shape]: open, stress: at % 1250 < 180 ? 0.8 : 0 };
}

function run(state: string, seconds: number, talking: boolean, seed = 1): FacePose[] {
  const driver = createFaceDriver(seed);
  driver.setState(state);
  const poses: FacePose[] = [];
  let next = 0;
  for (let at = 0; at < seconds * 1000; at += FRAME) {
    for (; next <= at; next += 33) if (talking) driver.setVoice(speech(next), next);
    poses.push(driver.update(at));
  }
  return poses;
}

/** How far a value travels per second, all its ups and downs added. */
const travel = (poses: FacePose[], of: (pose: FacePose) => number) =>
  poses.slice(1).reduce((sum, pose, i) => sum + Math.abs(of(pose) - of(poses[i] as FacePose)), 0) /
  ((poses.length * FRAME) / 1000);
const mouth = (p: FacePose) => p.weights.jawOpen ?? 0;
const eyes = (p: FacePose) =>
  (p.weights.lookRight ?? 0) - (p.weights.lookLeft ?? 0) + (p.weights.lookUp ?? 0) - (p.weights.lookDown ?? 0);
const part = (name: string, axis: 'yaw' | 'pitch' | 'roll') => (p: FacePose) => p.parts?.[name]?.[axis] ?? 0;

describe('a face that is alive (PANT-4482, PANT-4483)', () => {
  it('moves mouth, head, eyes and body while it speaks', () => {
    const poses = run('speaking', 30, true);
    expect(travel(poses, mouth)).toBeGreaterThan(0.8);
    expect(travel(poses, (p) => p.yaw)).toBeGreaterThan(5);
    expect(travel(poses, (p) => p.pitch)).toBeGreaterThan(5);
    expect(travel(poses, (p) => p.roll)).toBeGreaterThan(4);
    expect(travel(poses, eyes)).toBeGreaterThan(0.12);
    expect(travel(poses, part('wingLeft', 'roll'))).toBeGreaterThan(3);
  });

  it('keeps its mouth shut and everything else moving while it is quiet', () => {
    for (const state of ['idle', 'listening', 'thinking']) {
      const poses = run(state, 40, false);
      expect(travel(poses, mouth), state).toBe(0);
      expect(
        travel(poses, (p) => p.yaw),
        state,
      ).toBeGreaterThan(1);
      expect(
        travel(poses, (p) => p.pitch),
        state,
      ).toBeGreaterThan(1);
      expect(travel(poses, eyes), state).toBeGreaterThan(0.05);
      // In and out once is 2: 12 to 20 breaths a minute.
      const breaths = travel(poses, (p) => p.weights.breathe ?? 0) * 30;
      expect(breaths, state).toBeGreaterThan(11);
      expect(breaths, state).toBeLessThan(21);
      for (const name of ['body', 'neck', 'wingLeft', 'earLeft', 'tail3'])
        expect(travel(poses, part(name, 'roll')), `${state} ${name}`).toBeGreaterThan(0.3);
    }
  });

  it('is never still for a second, in any state', () => {
    for (const state of STATES)
      for (const seed of [1, 2, 3]) {
        const poses = run(state, 30, state === 'speaking', seed);
        for (let i = 0; i + 15 < poses.length; i += 15) {
          const second = poses.slice(i, i + 16);
          const head = travel(second, (p) => p.yaw) + travel(second, (p) => p.pitch) + travel(second, (p) => p.roll);
          expect(head, `${state} at ${i / 15} s`).toBeGreaterThan(state === 'speaking' ? 3 : 0.4);
        }
      }
  });

  it('stays within its limits and never jumps from one frame to the next', () => {
    for (const state of STATES) {
      const poses = run(state, 120, state === 'speaking', 5);
      poses.forEach((pose, i) => {
        expect(Math.abs(pose.yaw)).toBeLessThanOrEqual(18);
        expect(Math.abs(pose.pitch)).toBeLessThanOrEqual(15);
        expect(Math.abs(pose.roll)).toBeLessThanOrEqual(15);
        for (const [name, turn] of Object.entries(pose.parts ?? {}))
          for (const axis of ['yaw', 'pitch', 'roll'] as const) {
            expect(Math.abs(turn[axis]), `${state} ${name} ${axis}`).toBeLessThanOrEqual(34);
            const before = poses[i - 1]?.parts?.[name]?.[axis] ?? turn[axis];
            expect(Math.abs(turn[axis] - before), `${state} ${name} ${axis} step`).toBeLessThan(10);
          }
        const last = poses[i - 1] ?? pose;
        expect(Math.abs(pose.yaw - last.yaw) + Math.abs(pose.pitch - last.pitch)).toBeLessThan(7);
      });
    }
  });

  it('nods now and then while it listens, and not while it thinks', () => {
    const dips = (state: string) => {
      const poses = run(state, 60, false, 4);
      return poses.filter((p, i) => i > 8 && (poses[i - 8] as FacePose).pitch - p.pitch > 3).length;
    };
    expect(dips('listening')).toBeGreaterThan(10);
    expect(dips('thinking')).toBeLessThan(dips('listening') / 2);
  });

  it('does not flap: the mouth opens and shuts with the syllables, not faster', () => {
    const poses = run('speaking', 20, true);
    let turns = 0;
    let way = 0;
    for (let i = 1; i < poses.length; i++) {
      const by = mouth(poses[i] as FacePose) - mouth(poses[i - 1] as FacePose);
      if (Math.abs(by) < 0.04) continue;
      if (way !== 0 && Math.sign(by) !== way) turns += 1;
      way = Math.sign(by);
    }
    // Four syllables a second, in and out: at most eight turns a second.
    expect(turns / 20).toBeLessThan(8.5);
    expect(turns / 20).toBeGreaterThan(3);
  });
});
