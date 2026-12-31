// Turns a read model into what the Meet page receives (PANT-3170): plain JSON with base64 arrays, only the
// morphs the controls use, and where to point the camera so the head fills the tile.
import { bindControls, type FaceControl, MOUTH_SHAPES, PLAIN_MOUTH } from './controls.js';
import type { FaceModel, RigJoint } from './model.js';

/** One drawn part of the model; the arrays are base64 of little-endian Float32/Uint32 data. */
export interface LiveFacePrimitive {
  /** Base64 bytes, four per vertex: the parts that move it (0 none, n is `rig[n - 1]`) and how much, of 255. */
  joints?: string;
  jointWeights?: string;
  positions: string;
  normals: string;
  indices: string;
  uvs?: string;
  color: [number, number, number, number];
  texture?: number;
  alpha: 'opaque' | 'mask' | 'blend';
  alphaCutoff: number;
}

export interface LiveFacePayload {
  /** Shown on the camera when set, such as which stand-in test model is drawn. */
  notice?: string;
  /** The parts of the body that move (PANT-4483); without any, the whole model turns as a head. */
  rig?: RigJoint[];
  primitives: LiveFacePrimitive[];
  /** Base colour textures as data URLs. */
  textures: string[];
  /** Sparse morphs: base64 Uint32 vertex indices and Float32 xyz deltas. */
  morphs: { primitive: number; indices: string; deltas: string }[];
  /** Morphs (indices into `morphs`) and weights for each control the model can make. */
  controls: Partial<Record<FaceControl, { morph: number; weight: number }[]>>;
  /** The point the camera looks at, and the radius around it that should fill the tile's height. */
  frame: { center: [number, number, number]; radius: number };
}

const b64 = (array: Float32Array | Uint32Array | Uint8Array) =>
  Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');

/** How far the head may turn while its picture is framed, in degrees: the driver's limits, a little inside. */
const FRAME_TURNS = { yaw: 14, pitch: 9, roll: 9 };
const TILE_ASPECT = 16 / 9;
/** Free space above the head however it turns, and below the chin with the mouth wide open, in tile heights. */
const HEAD_ROOM = 0.045;
const CHIN_ROOM = 0.1;

/**
 * The box around everything the head carries (horns, hair, ears), however it turns within `FRAME_TURNS`, so
 * nothing is cut when it moves; the middle of the head itself, without its ears; and how low the face reaches
 * with its mouth open: the lowest place the mouth moves or, for a shape that moves only the lips, the lowest of
 * the same mesh right under the mouth. Long hair, behind or beside the mouth, is not taken for a chin. The lowest
 * of the head counts when no shape opens the mouth. Undefined for a model without a head bone, or where the head is all there is.
 */
function headBox(model: FaceModel): { min: number[]; max: number[]; middle: number[]; chin: number } | undefined {
  const rig = model.rig;
  const head = rig?.findIndex((joint) => joint.part === 'head') ?? -1;
  if (!rig || head < 0) return undefined;
  const pivot = rig[head]?.pivot ?? [0, 0, 0];
  const carried = rig.map((_, i) => {
    for (let at = i; at >= 0; at = rig[at]?.parent ?? -1) if (at === head) return true;
    return false;
  });
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  // The head itself, at rest.
  const own = { min: [...min], max: [...max] };
  let chin = Infinity;
  let lowest = Infinity;
  const jaw = new Map<number, number>();
  /** The drawn parts the mouth's shapes belong to, and the points of them that may be the chin. */
  const faces = new Set<number>();
  const under: number[][] = [];
  const mouth = { min: [...min], max: [...max] };
  const controls = bindControls(model);
  for (const { morph, weight } of controls.aa ?? controls.jawOpen ?? []) {
    const target = model.morphs[morph];
    if (!target) continue;
    faces.add(target.primitive);
    target.indices.forEach((vertex, k) => {
      const key = target.primitive * 1e7 + vertex;
      jaw.set(key, (jaw.get(key) ?? 0) + (target.deltas[k * 3 + 1] ?? 0) * weight);
    });
  }
  // A sculpted shape may stir the whole head by a hair; only what clearly goes down is the mouth and chin.
  let deepest = 0;
  for (const by of jaw.values()) deepest = Math.min(deepest, by);
  let others = 0;
  const grow = (box: { min: number[]; max: number[] }, p: number[]) => {
    for (let k = 0; k < 3; k++) {
      box.min[k] = Math.min(box.min[k] ?? 0, p[k] ?? 0);
      box.max[k] = Math.max(box.max[k] ?? 0, p[k] ?? 0);
    }
  };
  const turns: [number, number, number][] = [];
  for (const yaw of [-1, 1])
    for (const pitch of [-1, 1])
      for (const roll of [-1, 1])
        turns.push([
          (yaw * FRAME_TURNS.yaw * Math.PI) / 180,
          (pitch * FRAME_TURNS.pitch * Math.PI) / 180,
          (roll * FRAME_TURNS.roll * Math.PI) / 180,
        ]);
  for (const [primitive, { positions, joints, jointWeights }] of model.primitives.entries()) {
    for (let i = 0; i * 3 < positions.length; i++) {
      let share = 0;
      let still = 0;
      for (let k = i * 4; k < i * 4 + 4; k++)
        if (carried[(joints?.[k] ?? 0) - 1]) {
          share += (jointWeights?.[k] ?? 0) / 255;
          if (joints?.[k] === head + 1) still += (jointWeights?.[k] ?? 0) / 255;
        }
      if (share < 0.6) {
        others += 1;
        continue;
      }
      const at = [positions[i * 3] ?? 0, positions[i * 3 + 1] ?? 0, positions[i * 3 + 2] ?? 0];
      if (still >= 0.6) grow(own, at);
      const drop = jaw.get(primitive * 1e7 + i) ?? 0;
      if (drop < 0 && drop <= deepest * 0.05) {
        chin = Math.min(chin, (at[1] ?? 0) + drop);
        grow(mouth, at);
      }
      if (faces.has(primitive)) under.push(at);
      lowest = Math.min(lowest, at[1] ?? 0);
      const [x, y, z] = at.map((v, k) => v - (pivot[k] ?? 0)) as [number, number, number];
      for (const [yaw, pitch, roll] of turns) {
        // Roll, then pitch, then yaw, as the renderer turns it.
        const x1 = x * Math.cos(roll) - y * Math.sin(roll);
        const y1 = x * Math.sin(roll) + y * Math.cos(roll);
        const y2 = y1 * Math.cos(pitch) + z * Math.sin(pitch);
        const z2 = -y1 * Math.sin(pitch) + z * Math.cos(pitch);
        const x3 = x1 * Math.cos(yaw) + z2 * Math.sin(yaw);
        const z3 = -x1 * Math.sin(yaw) + z2 * Math.cos(yaw);
        grow({ min, max }, [x3 + pivot[0], y2 + pivot[1], z3 + pivot[2]]);
      }
    }
  }
  if (!Number.isFinite(own.min[0]) || others === 0) return undefined;
  const middle = own.min.map((v, k) => (v + (own.max[k] ?? 0)) / 2);
  // Under the mouth: no farther to the side than it reaches, and in the front half of the head.
  for (const [x = 0, y = 0, z = 0] of under)
    if (x >= (mouth.min[0] ?? 0) && x <= (mouth.max[0] ?? 0) && z >= (middle[2] ?? 0)) chin = Math.min(chin, y);
  return {
    min,
    max,
    middle,
    chin: Number.isFinite(chin) ? chin : lowest,
  };
}

/**
 * Head and shoulders (PANT-4485): where a model has a head bone and something below it, the head with its horns
 * or hair fills most of the tile, nothing of it is cut when it turns, and what is under it runs out of the
 * bottom. Without a head bone, a full-size figure is framed at its top, and a head alone is framed whole.
 */
export function faceFrame(model: FaceModel): LiveFacePayload['frame'] {
  const { min, max } = model.bounds;
  const width = max[0] - min[0];
  const height = max[1] - min[1];
  const depth = max[2] - min[2];
  const centerX = (min[0] + max[0]) / 2;
  const centerZ = (min[2] + max[2]) / 2;
  const head = headBox(model);
  if (head) {
    const [x = 0, , z = 0] = head.middle;
    // The tile's height in the model's units: from the highest horn to the open mouth, or by the width of a broad head.
    const side = Math.max((head.max[0] ?? 0) - x, x - (head.min[0] ?? 0));
    const tall = Math.max(
      ((head.max[1] ?? 0) - head.chin) / (1 - HEAD_ROOM - CHIN_ROOM),
      (side * 2) / TILE_ASPECT / 0.92,
    );
    const top = (head.max[1] ?? 0) + tall * HEAD_ROOM;
    // The renderer shows 2.6 radii of height, and puts the centre 0.22 of a radius above the middle.
    const radius = tall / 2.6;
    // The face stands in the middle; what the figure has beside it runs out of the tile.
    return { center: [x, top - tall / 2 + radius * 0.22, z], radius };
  }
  if (model.head) {
    const radius = Math.max(height / 9, 0.05);
    return { center: [model.head[0], model.head[1] + radius * 0.35, model.head[2]], radius };
  }
  // A figure much taller than it is deep is more than a head: frame its top, about one ninth of its height.
  if (height > depth * 3 && height > width * 0.6) {
    const radius = height / 9;
    return { center: [centerX, max[1] - radius, centerZ], radius };
  }
  return { center: [centerX, (min[1] + max[1]) / 2, centerZ], radius: Math.max(height, width) * 0.55 || 1 };
}

/** Builds the page payload for a model; `notice` overrides the model's own test-model marking. */
export function faceModelPayload(model: FaceModel, notice?: string): LiveFacePayload {
  const bound = bindControls(model);
  // A model with the five mouth shapes is moved by them; the plain jaw and lip controls would double them.
  if (MOUTH_SHAPES.some((shape) => bound[shape])) for (const control of PLAIN_MOUTH) delete bound[control];
  const used = new Map<number, number>();
  const morphs: LiveFacePayload['morphs'] = [];
  const controls: LiveFacePayload['controls'] = {};
  for (const [control, binds] of Object.entries(bound) as [FaceControl, { morph: number; weight: number }[]][]) {
    const list = [];
    for (const bind of binds) {
      const morph = model.morphs[bind.morph];
      if (!morph || morph.indices.length === 0) continue;
      let slot = used.get(bind.morph);
      if (slot === undefined) {
        slot = morphs.push({ primitive: morph.primitive, indices: b64(morph.indices), deltas: b64(morph.deltas) }) - 1;
        used.set(bind.morph, slot);
      }
      list.push({ morph: slot, weight: bind.weight });
    }
    if (list.length > 0) controls[control] = list;
  }
  const text = notice ?? model.testModel;
  return {
    ...(text ? { notice: text } : {}),
    ...(model.rig ? { rig: model.rig } : {}),
    primitives: model.primitives.map((p) => ({
      ...(p.joints && p.jointWeights ? { joints: b64(p.joints), jointWeights: b64(p.jointWeights) } : {}),
      positions: b64(p.positions),
      normals: b64(p.normals),
      indices: b64(p.indices),
      ...(p.uvs ? { uvs: b64(p.uvs) } : {}),
      color: p.color,
      ...(p.texture === undefined ? {} : { texture: p.texture }),
      alpha: p.alpha,
      alphaCutoff: p.alphaCutoff,
    })),
    textures: model.textures.map((t) => `data:${t.mime};base64,${Buffer.from(t.bytes).toString('base64')}`),
    morphs,
    controls,
    frame: faceFrame(model),
  };
}
