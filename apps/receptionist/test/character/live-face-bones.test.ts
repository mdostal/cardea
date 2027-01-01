// The puppet jaw (PANT-3455): a model with no face morphs, such as a generated creature head, still talks on
// the Meet camera by turning its jaw bone, and shuts its eyelid bones to blink. A model with morphs is unchanged.
import { describe, expect, it } from 'vitest';
import { bindControls } from '../../src/character/live-face/controls.js';
import { createFaceDriver } from '../../src/character/live-face/driver.js';
import { JAW_BONE_TURN, readFaceModel } from '../../src/character/live-face/model.js';
import { faceModelPayload } from '../../src/character/live-face/payload.js';
import { FACE_MODEL_JAW, FACE_MODEL_MORPHS, faceModelBytes } from '../support/face-model.js';

function read(bytes: Uint8Array) {
  const result = readFaceModel(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.model;
}

const floats = (b64: string) => {
  const bytes = Buffer.from(b64, 'base64');
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
};
const uints = (b64: string) => {
  const bytes = Buffer.from(b64, 'base64');
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
};

describe('jaw bone for a model without face morphs (PANT-3455)', () => {
  it('turns the vertices skinned to the jaw bone about it: the chin swings down and back', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'skin' }));
    expect(model.bones?.jaw).toEqual([0]);
    const jaw = model.morphs[0];
    const positions = model.primitives[0]?.positions ?? new Float32Array();
    expect(jaw?.indices.length).toBeGreaterThan(0);
    const pivot = [0, 0.25 + FACE_MODEL_JAW[1], FACE_MODEL_JAW[2]];
    for (let k = 0; k < (jaw?.indices.length ?? 0); k++) {
      const v = jaw?.indices[k] ?? 0;
      const y = (positions[v * 3 + 1] ?? 0) - (pivot[1] ?? 0);
      const z = (positions[v * 3 + 2] ?? 0) - (pivot[2] ?? 0);
      const dy = jaw?.deltas[k * 3 + 1] ?? 0;
      const dz = jaw?.deltas[k * 3 + 2] ?? 0;
      // Only the lower front of the head moves, and down: a turn about the jaw, so the distance holds.
      expect(y).toBeLessThan(0);
      expect(jaw?.deltas[k * 3]).toBe(0);
      expect(dy).toBeLessThan(0);
      expect(Math.hypot(y + dy, z + dz)).toBeCloseTo(Math.hypot(y, z), 5);
      expect(Math.atan2(y + dy, z + dz) - Math.atan2(y, z)).toBeCloseTo(-JAW_BONE_TURN, 4);
    }
  });

  it('binds jawOpen to the jaw bone, and the payload carries it to the page', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'skin' }));
    expect(bindControls(model)).toEqual({ jawOpen: [{ morph: 0, weight: 1 }] });
    const payload = faceModelPayload(model);
    expect(payload.controls).toEqual({ jawOpen: [{ morph: 0, weight: 1 }] });
    expect(uints(payload.morphs[0]?.indices ?? '')).toEqual(model.morphs[0]?.indices);
    expect(floats(payload.morphs[0]?.deltas ?? '')).toEqual(model.morphs[0]?.deltas);
  });

  it('lip-flaps: the voice opens the jaw bone and silence shuts it', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'skin' }));
    const payload = faceModelPayload(model);
    const driver = createFaceDriver(3);
    driver.setState('speaking');
    let open = 0;
    for (let t = 0; t <= 400; t += 33) {
      driver.setVoice({ level: 0.6, voiced: true, aa: 0.8, ih: 0, ou: 0, ee: 0, oh: 0 }, t);
      open = Math.max(open, driver.update(t).weights.jawOpen ?? 0);
    }
    expect(open).toBeGreaterThan(0.5);
    let shut = 1;
    for (let t = 433; t <= 900; t += 33) {
      driver.setVoice({ level: 0, voiced: false, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }, t);
      shut = driver.update(t).weights.jawOpen ?? 0;
    }
    expect(shut).toBeLessThan(0.05);
    // The page moves each jaw vertex by its delta times the jawOpen weight.
    expect(payload.controls.jawOpen?.[0]?.weight).toBe(1);
  });

  it('finds the jaw by its VRM humanoid bone, in VRM 1.0 and 0.x', () => {
    const vrm0 = read(faceModelBytes({ morphs: [], jawBone: 'skin', vrm: 0 }));
    const vrm1 = read(faceModelBytes({ morphs: [], jawBone: 'skin', vrm: 1 }));
    const jawOf = (model: ReturnType<typeof read>) => model.morphs[model.bones?.jaw?.[0] ?? -1];
    expect(jawOf(vrm1)?.deltas[1]).toBeLessThan(0);
    // The test head's chin is at +Z in the file, so once a VRM 0.x is turned it sits behind the jaw: the same
    // vertices move, the other way.
    expect(jawOf(vrm0)?.indices).toEqual(jawOf(vrm1)?.indices);
    expect(jawOf(vrm0)?.deltas[1]).toBeGreaterThan(0);
  });

  it('moves the whole of an unskinned mesh hung under the jaw bone, as a creature lower jaw', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'child' }));
    expect(model.primitives).toHaveLength(2);
    expect(model.bones?.jaw).toHaveLength(1);
    const jaw = model.morphs[model.bones?.jaw?.[0] ?? -1];
    expect(jaw?.primitive).toBe(1);
    expect(jaw?.indices.length).toBe((model.primitives[1]?.positions.length ?? 0) / 3);
    expect(bindControls(model).jawOpen).toEqual([{ morph: model.bones?.jaw?.[0], weight: 1 }]);
  });

  it('shuts the eyelid bones to blink when there is no blink morph', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'skin', lidBones: true }));
    expect(model.bones?.lids).toHaveLength(2);
    const controls = bindControls(model);
    expect(controls.blink?.map((b) => b.morph).sort()).toEqual([...(model.bones?.lids ?? [])].sort());
    for (const lid of model.bones?.lids ?? []) expect(model.morphs[lid]?.indices.length).toBeGreaterThan(0);
  });

  it('leaves out the blink without an eyelid bone or morph', () => {
    expect(bindControls(read(faceModelBytes({ morphs: [], jawBone: 'skin' }))).blink).toBeUndefined();
  });

  it('leaves a model with face morphs as it was, even when it also has a jaw bone', () => {
    const plain = faceModelPayload(read(faceModelBytes()));
    const boned = read(faceModelBytes({ jawBone: 'skin', lidBones: true }));
    // The bone morphs come after the model's own, and nothing binds them.
    expect(boned.morphs.slice(0, FACE_MODEL_MORPHS.length).map((m) => m.name)).toEqual(FACE_MODEL_MORPHS);
    expect(bindControls(boned)).toEqual(bindControls(read(faceModelBytes())));
    expect(faceModelPayload(boned).controls).toEqual(plain.controls);
    expect(faceModelPayload(boned).morphs).toEqual(plain.morphs);
    // A VRM with its own mouth shapes and a humanoid jaw keeps the shapes.
    const vrm = read(faceModelBytes({ vrm: 1, jawBone: 'skin' }));
    expect(bindControls(vrm)).toEqual(bindControls(read(faceModelBytes({ vrm: 1 }))));
  });

  it('adds nothing to a model without a jaw or eyelid bone', () => {
    expect(read(faceModelBytes()).bones).toBeUndefined();
    expect(bindControls(read(faceModelBytes({ morphs: [] })))).toEqual({});
  });
});

describe('meeting gaze and head (PANT-3431)', () => {
  it('looks in four directions about both eye pivots and carries eyes and jaw with the head', () => {
    const model = read(faceModelBytes({ morphs: [], jawBone: 'skin', eyeBones: true }));
    const payload = faceModelPayload(model);
    expect(payload.rig).toEqual([{ part: 'head', parent: -1, pivot: [0, 0.25, 0] }]);
    // Every vertex goes with the head, whichever bone under it carries it.
    const { joints = new Uint8Array(), jointWeights = new Uint8Array() } = model.primitives[0] ?? {};
    expect((joints.length / 4) * 3).toBe(model.primitives[0]?.positions.length);
    expect(joints.every((joint, i) => (i % 4 === 0 ? joint === 1 : joint === 0))).toBe(true);
    expect(jointWeights.every((weight, i) => weight === (i % 4 === 0 ? 255 : 0))).toBe(true);
    for (const [key, axis, sign] of [
      ['lookLeft', 0, 1],
      ['lookRight', 0, -1],
      ['lookUp', 1, 1],
      ['lookDown', 1, -1],
    ] as const) {
      const binds = payload.controls[key] ?? [];
      expect(binds).toHaveLength(2);
      for (const bind of binds) {
        const delta = floats(payload.morphs[bind.morph]?.deltas ?? '');
        expect(delta.some((v, i) => i % 3 === axis && v * sign > 0.005)).toBe(true);
      }
    }
    expect(bindControls({ ...model, expressions: { lookleft: [{ morph: 0, weight: 0.4 }] } }).lookLeft).toEqual([
      { morph: 0, weight: 0.4 },
    ]);
  });

  it('leaves a rigid sibling still while carrying a nested jaw', () => {
    const payload = faceModelPayload(read(faceModelBytes({ morphs: [], jawBone: 'child' })));
    expect(payload.primitives[0]?.joints).toBeUndefined();
    expect(payload.primitives[1]?.joints).toBeTruthy();
    expect(faceModelPayload(read(faceModelBytes())).rig).toBeUndefined();
  });
});
