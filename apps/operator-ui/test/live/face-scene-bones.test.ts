// The puppet jaw in the operator UI (PANT-3455): a model without mouth shapes opens its jaw bone with the
// voice and shuts its eyelid bones to blink; a model with shapes leaves its bones alone.
import { type Object3D, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';
import { faceModelBytes } from '../../../receptionist/test/support/face-model.ts';
import { rigOf } from '../../src/live/face-scene';

const buffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const pose = (weights: Record<string, number>) => ({ weights, yaw: 0, pitch: 0, roll: 0 });
const turn = (node: Object3D | undefined) => node?.quaternion.clone() ?? new Quaternion();
/** How far `node` has turned from `rest`, in radians. */
const moved = (node: Object3D | undefined, rest: Quaternion) => turn(node).angleTo(rest);

describe('jaw and eyelid bones in the face scene (PANT-3455)', () => {
  it('opens the jaw bone with jawOpen and shuts it again', async () => {
    const rig = await rigOf(buffer(faceModelBytes({ morphs: [], jawBone: 'skin' })));
    const jaw = rig.root.getObjectByName('Jaw');
    expect(jaw).toBeDefined();
    const rest = turn(jaw);
    rig.move(pose({ jawOpen: 1 }), 0, 0, true);
    expect(moved(jaw, rest)).toBeCloseTo((18 * Math.PI) / 180, 4);
    rig.move(pose({ jawOpen: 0 }), 0, 0, true);
    expect(moved(jaw, rest)).toBeCloseTo(0, 5);
  });

  it('finds the jaw by its VRM humanoid bone', async () => {
    for (const vrm of [0, 1] as const) {
      const rig = await rigOf(buffer(faceModelBytes({ morphs: [], jawBone: 'skin', vrm })));
      const jaw = rig.root.getObjectByName('Jaw');
      const rest = turn(jaw);
      rig.move(pose({ jawOpen: 1 }), 0, 0, true);
      expect(moved(jaw, rest)).toBeGreaterThan(0.1);
    }
  });

  it('shuts the eyelid bones with blink', async () => {
    const rig = await rigOf(buffer(faceModelBytes({ morphs: [], jawBone: 'skin', lidBones: true })));
    const lids = ['Eyelid_Upper_L', 'Eyelid_Upper_R'].map((name) => rig.root.getObjectByName(name));
    const rest = lids.map(turn);
    rig.move(pose({ blink: 1 }), 0, 0, true);
    lids.forEach((lid, k) => {
      expect(moved(lid, rest[k] ?? new Quaternion())).toBeCloseTo((30 * Math.PI) / 180, 4);
    });
  });

  it('leaves the jaw bone alone on a model with mouth shapes', async () => {
    const rig = await rigOf(buffer(faceModelBytes({ jawBone: 'skin' })));
    const jaw = rig.root.getObjectByName('Jaw');
    const rest = turn(jaw);
    rig.move(pose({ jawOpen: 1, blink: 1 }), 0, 0, true);
    expect(moved(jaw, rest)).toBeCloseTo(0, 6);
  });
});
