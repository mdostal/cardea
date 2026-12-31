// PANT-4483, PANT-4485: the body's parts are found by the names of their bones, each vertex knows what moves it, and
// the tile shows head and shoulders without cutting anything the head carries.
import { describe, expect, it } from 'vitest';
import { readFaceModel } from '../../src/character/live-face/model.js';
import { faceFrame, faceModelPayload } from '../../src/character/live-face/payload.js';
import { rigBones } from '../../src/character/live-face/rig.js';
import { faceModelBytes } from '../support/face-model.js';

const read = (bytes: Uint8Array) => {
  const result = readFaceModel(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.model;
};

describe('the parts of a body (PANT-4483)', () => {
  it('finds body, neck, head, wings, ears and tail, each after what carries it', () => {
    const rig = read(faceModelBytes({ figure: true })).rig ?? [];
    const carrier = Object.fromEntries(rig.map((joint) => [joint.part, rig[joint.parent]?.part]));
    expect(carrier).toEqual({
      body: undefined,
      neck: 'body',
      head: 'neck',
      wingLeft: 'body',
      wingRight: 'body',
      earLeft: 'head',
      earRight: 'head',
      tail1: 'body',
      tail2: 'tail1',
      tail3: 'tail2',
      tail4: 'tail3',
    });
    rig.forEach((joint, i) => {
      expect(joint.parent).toBeLessThan(i);
    });
    expect(rig.find((joint) => joint.part === 'neck')?.pivot[1]).toBeCloseTo(0.08, 5);
    // Raising a wing follows the side it reaches to.
    expect(rig.find((joint) => joint.part === 'wingLeft')?.out).toBe(1);
    expect(rig.find((joint) => joint.part === 'wingRight')?.out).toBe(-1);
  });

  it('knows the names makers use, and leaves meshes and other bones alone', () => {
    const parts = (...names: string[]) =>
      [...rigBones(names.map((name, depth) => ({ name, depth })))].map(([p, b]) => [p, b.name]);
    expect(parts('Hips', 'Spine', 'Chest', 'Neck', 'Head')).toEqual([
      ['body', 'Chest'],
      ['neck', 'Neck'],
      ['head', 'Head'],
    ]);
    expect(parts('LeftWing', 'wing.R', 'Ear_L', 'right_ear')).toEqual([
      ['wingLeft', 'LeftWing'],
      ['wingRight', 'wing.R'],
      ['earLeft', 'Ear_L'],
      ['earRight', 'right_ear'],
    ]);
    expect(parts('Tail', 'Tail.001', 'Tail.002', 'Tail.003', 'Tail.004')).toHaveLength(4);
    expect(parts('Forearm_L', 'gear', 'head_mesh', 'bodyguard', 'Swing_L')).toEqual([]);
  });

  it('gives every vertex weights that add up, and a model without bones none', () => {
    for (const p of read(faceModelBytes({ figure: true })).primitives) {
      expect(p.joints?.length).toBe((p.positions.length / 3) * 4);
      for (let i = 0; i < (p.jointWeights?.length ?? 0); i += 4)
        expect(
          Array.from(p.jointWeights ?? [])
            .slice(i, i + 4)
            .reduce((a, b) => a + b, 0),
        ).toBe(255);
    }
  });
});

describe('head and shoulders (PANT-4485)', () => {
  /** Where a point lands on the tile, 0 at the top and 1 at the bottom; the renderer's own rule. */
  const down = (y: number, frame: { center: number[]; radius: number }) =>
    0.5 - (y - ((frame.center[1] ?? 0) - frame.radius * 0.22)) / (2.6 * frame.radius);

  it('fills most of the tile with the head, ears and all, and lets the body run out of it', () => {
    const model = read(faceModelBytes({ figure: true }));
    const frame = faceFrame(model);
    const earTip = 0.44;
    const chin = 0.15;
    expect(down(earTip, frame)).toBeGreaterThan(0.03);
    expect(down(earTip, frame)).toBeLessThan(0.2);
    expect(down(chin, frame) - down(earTip, frame)).toBeGreaterThan(0.5);
    expect(down(model.bounds.min[1], frame)).toBeGreaterThan(1.1);
  });

  it('keeps the head as large when long hair hangs far below the chin', () => {
    const plain = read(faceModelBytes({ figure: true }));
    const haired = read(faceModelBytes({ figure: true, longHair: true }));
    // The hair is there, and the head carries it.
    expect(haired.primitives.length).toBe(plain.primitives.length + 1);
    expect(faceFrame(haired).radius / faceFrame(plain).radius).toBeCloseTo(1, 1);
    // Without a shape that opens the mouth, the lowest of the head still counts.
    const mute = (longHair: boolean) =>
      faceFrame(read(faceModelBytes({ figure: true, longHair, morphs: ['brow_up'] })));
    expect(mute(true).radius).toBeGreaterThan(mute(false).radius * 1.3);
  });

  it('keeps the chin in the tile when the mouth shape moves only the lips', () => {
    const lips = (options: object = {}) => read(faceModelBytes({ figure: true, morphs: ['vrc.v_aa'], ...options }));
    const chin = 0.15;
    for (const model of [lips(), lips({ longHair: true })]) {
      expect(model.morphs[0]?.indices.length).toBeGreaterThan(0);
      expect(down(chin, faceFrame(model))).toBeLessThan(0.93);
    }
    const plain = faceFrame(lips()).radius;
    expect(faceFrame(lips({ longHair: true })).radius / plain).toBeCloseTo(1, 1);
    // Hair in the same mesh as the face, as many makers export it, is still no chin.
    const model = lips({ longHair: true });
    const face = model.primitives[model.morphs[0]?.primitive ?? 0];
    const tall = ({ positions }: { positions: Float32Array }) => {
      const heights = positions.filter((_, i) => i % 3 === 1);
      return Math.max(...heights) - Math.min(...heights);
    };
    const [hair] = [...model.primitives].sort((a, b) => tall(b) - tall(a));
    if (!face?.joints || !face.jointWeights || !hair?.joints || !hair.jointWeights) throw new Error('no hair');
    face.positions = Float32Array.from([...face.positions, ...hair.positions]);
    face.joints = Uint8Array.from([...face.joints, ...hair.joints]);
    face.jointWeights = Uint8Array.from([...face.jointWeights, ...hair.jointWeights]);
    model.primitives.splice(model.primitives.indexOf(hair), 1);
    expect(faceFrame(model).radius / plain).toBeCloseTo(1, 1);
    expect(down(chin, faceFrame(model))).toBeLessThan(0.93);
  });

  it('refuses a mesh with a point at a place that is not a number', () => {
    const model = JSON.parse(new TextDecoder().decode(faceModelBytes({ json: 'data-uri' })));
    const bytes = () => new TextEncoder().encode(JSON.stringify(model));
    const refused = { ok: false, reason: 'a vertex position is not a number' };
    const [kind, data] = model.buffers[0].uri.split(',');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const buffer = Buffer.from(data, 'base64');
      buffer.writeFloatLE(bad, model.bufferViews[model.accessors[0].bufferView].byteOffset + 4);
      model.buffers[0].uri = `${kind},${buffer.toString('base64')}`;
      expect(readFaceModel(bytes())).toEqual(refused);
    }
    model.buffers[0].uri = `${kind},${data}`;
    expect(readFaceModel(bytes()).ok).toBe(true);
    // A place too far away to be written down is none either.
    model.nodes.find((node: { name: string }) => node.name === 'face').translation = [0, 1e39, 0];
    expect(readFaceModel(bytes())).toEqual(refused);
  });

  it('refuses a model with a bone at a place that is not a number', () => {
    const model = JSON.parse(new TextDecoder().decode(faceModelBytes({ json: 'data-uri' })));
    const bytes = () => new TextEncoder().encode(JSON.stringify(model));
    expect(readFaceModel(bytes()).ok).toBe(true);
    model.nodes[0].scale = [10, 10, 10];
    model.nodes.find((node: { name: string }) => node.name === 'head').translation = [0, 1e308, 0];
    expect(readFaceModel(bytes())).toMatchObject({ ok: false, reason: expect.stringContaining('bone position') });
  });

  it('frames a head alone whole, as before', () => {
    const model = read(faceModelBytes());
    const frame = faceFrame(model);
    expect(down(model.bounds.max[1], frame)).toBeGreaterThan(0);
    expect(down(model.bounds.min[1], frame)).toBeLessThan(1);
    expect(faceModelPayload(model).frame).toEqual(frame);
  });
});
