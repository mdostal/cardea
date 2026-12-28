// Turns a read model into what the Meet page receives (PANT-3170): plain JSON with base64 arrays, only the
// morphs the controls use, and where to point the camera so the head fills the tile.
import { bindControls, type FaceControl, MOUTH_SHAPES, PLAIN_MOUTH } from './controls.js';
import type { FaceModel } from './model.js';

/** One drawn part of the model; the arrays are base64 of little-endian Float32/Uint32 data. */
export interface LiveFacePrimitive {
  headWeights?: string;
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
  headPivot?: [number, number, number];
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

const b64 = (array: Float32Array | Uint32Array) =>
  Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');

/** Frames the head: a VRM's head bone, the top of a full-size figure, or the whole of a head-only model. */
export function faceFrame(model: FaceModel): LiveFacePayload['frame'] {
  const { min, max } = model.bounds;
  const width = max[0] - min[0];
  const height = max[1] - min[1];
  const depth = max[2] - min[2];
  const centerX = (min[0] + max[0]) / 2;
  const centerZ = (min[2] + max[2]) / 2;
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
    ...(model.headPivot ? { headPivot: model.headPivot } : {}),
    primitives: model.primitives.map((p) => ({
      ...(p.headWeights ? { headWeights: b64(p.headWeights) } : {}),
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
