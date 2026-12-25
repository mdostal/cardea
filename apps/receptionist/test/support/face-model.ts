// A small rigged head for the live-face tests (PANT-3170): a sphere with named morph targets, written as a
// GLB (or glTF JSON with data-URI buffers), optionally as a VRM 0.x or 1.0 with expression presets and a
// head bone, and optionally with a jaw bone and eyelid bones (PANT-3455). Big enough to show on a 1280x720 camera, small enough to build in a millisecond.

export interface FaceModelOptions {
  /** Morph target names; each moves a different part of the sphere (see `delta`). */
  morphs?: string[];
  /** Store morph targets sparse (only moved vertices) instead of dense. */
  sparse?: boolean;
  /** A translation on the head's node. */
  translation?: [number, number, number];
  /** `cardea_test_model` in `asset.extras`. */
  testModel?: string;
  /** Write as a VRM with presets bound to the first morphs: VRM 1.0 (`VRMC_vrm`) or 0.x (`VRM`). */
  vrm?: 0 | 1;
  /** glTF JSON with the buffer as a data URI, or as an outside file (which the reader refuses). */
  json?: 'data-uri' | 'external';
  /** Sphere resolution; vertices = (rings + 1) * (segments + 1). */
  rings?: number;
  segments?: number;
  /** Base colour of the head. */
  color?: [number, number, number, number];
  /**
   * A jaw bone under the head: `skin` skins the lower front of the sphere to it (a VRM names it its humanoid
   * jaw), `child` hangs an unskinned copy of the sphere under it, as a creature's separate lower jaw.
   */
  jawBone?: 'skin' | 'child';
  /** Upper eyelid bones, with the band of the sphere around the eyes skinned to them (needs `jawBone: 'skin'`). */
  lidBones?: boolean;
  /** Use the same band for eye joints instead of lids. */
  eyeBones?: boolean;
}

/** Where the jaw bone sits, relative to the head centre: behind and a little below it. */
export const FACE_MODEL_JAW = [0, -0.03, -0.02] as const;

export const FACE_MODEL_MORPHS = [
  'jaw_drop',
  'eyes_closed_l',
  'eyes_closed_r',
  'lip_corner_puller_l',
  'lip_corner_puller_r',
  'inner_brow_raiser_l',
  'lip_funneler_lt',
];

const RADIUS = 0.1;
const CENTER_Y = 0.25;

/** How far a named morph moves a vertex at (x, y, z) relative to the head centre. */
function delta(name: string, x: number, y: number, z: number): [number, number, number] {
  const front = z > 0.03;
  if (name.includes('jaw') && y < -0.02 && front) return [0, -0.04, 0.01];
  if (name.includes('eyes_closed') && y > 0.01 && y < 0.05 && front) return [0, -0.01, -0.01];
  if (name.includes('lip_corner_puller') && y < 0 && y > -0.05 && front) return [Math.sign(x) * 0.015, 0.01, 0];
  if (name.includes('brow') && y > 0.04 && front) return [0, 0.015, 0];
  if (name.includes('funneler') && y < 0 && y > -0.05 && front) return [-x * 0.3, 0, 0.01];
  return [0, 0, 0];
}

function sphere(rings: number, segments: number) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const theta = (r / rings) * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const phi = (s / segments) * Math.PI * 2;
      positions.push(
        RADIUS * Math.sin(theta) * Math.sin(phi),
        CENTER_Y + RADIUS * Math.cos(theta),
        RADIUS * Math.sin(theta) * Math.cos(phi),
      );
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s;
      const b = a + segments + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint16Array.from(indices) };
}

/** Builds the head model's bytes. */
export function faceModelBytes(options: FaceModelOptions = {}): Uint8Array {
  const names = options.morphs ?? FACE_MODEL_MORPHS;
  const { positions, indices } = sphere(options.rings ?? 16, options.segments ?? 24);
  const count = positions.length / 3;
  const chunks: Uint8Array[] = [];
  const bufferViews: { buffer: 0; byteOffset: number; byteLength: number }[] = [];
  const accessors: Record<string, unknown>[] = [];
  let length = 0;
  const view = (array: Float32Array | Uint8Array | Uint16Array | Uint32Array) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    chunks.push(padded);
    length += padded.length;
    return bufferViews.length - 1;
  };
  const accessor = (a: Record<string, unknown>) => accessors.push(a) - 1;

  const position = accessor({
    bufferView: view(positions),
    componentType: 5126,
    count,
    type: 'VEC3',
    min: [-RADIUS, CENTER_Y - RADIUS, -RADIUS],
    max: [RADIUS, CENTER_Y + RADIUS, RADIUS],
  });
  const index = accessor({ bufferView: view(indices), componentType: 5123, count: indices.length, type: 'SCALAR' });
  // Skin joints: 0 the head, 1 the jaw, 2 and 3 the left and right upper eyelids.
  const eyeBand = options.lidBones || options.eyeBones;
  const skinned = options.jawBone === 'skin';
  const attributes: Record<string, number> = { POSITION: position };
  if (skinned) {
    const joints = new Uint8Array(count * 4);
    const weights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3] ?? 0;
      const y = (positions[i * 3 + 1] ?? 0) - CENTER_Y;
      const z = positions[i * 3 + 2] ?? 0;
      const front = z > 0.03;
      let joint = 0;
      if (y < -0.02 && front) joint = 1;
      else if (eyeBand && y > 0.01 && y < 0.05 && front) joint = x < 0 ? 2 : 3;
      joints[i * 4] = joint;
      weights[i * 4] = 1;
    }
    attributes.JOINTS_0 = accessor({ bufferView: view(joints), componentType: 5121, count, type: 'VEC4' });
    attributes.WEIGHTS_0 = accessor({ bufferView: view(weights), componentType: 5126, count, type: 'VEC4' });
  }
  // Every joint only moves, so its inverse bind matrix moves back from where it sits.
  const jointPlaces: [number, number, number][] = [
    [0, CENTER_Y, 0],
    [0, CENTER_Y + FACE_MODEL_JAW[1], FACE_MODEL_JAW[2]],
    ...(eyeBand
      ? ([
          [-0.03, CENTER_Y + 0.03, 0.07],
          [0.03, CENTER_Y + 0.03, 0.07],
        ] as [number, number, number][])
      : []),
  ];
  const inverseBind = skinned
    ? accessor({
        bufferView: view(
          Float32Array.from(jointPlaces.flatMap(([x, y, z]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1])),
        ),
        componentType: 5126,
        count: jointPlaces.length,
        type: 'MAT4',
      })
    : undefined;
  const targets = names.map((name) => {
    const dense = new Float32Array(count * 3);
    const moved: number[] = [];
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3] ?? 0;
      const y = (positions[i * 3 + 1] ?? 0) - CENTER_Y;
      const z = positions[i * 3 + 2] ?? 0;
      const d = delta(name, x, y, z);
      dense.set(d, i * 3);
      if (d.some((v) => v !== 0)) {
        moved.push(i);
        values.push(...d);
      }
    }
    if (!options.sparse)
      return { POSITION: accessor({ bufferView: view(dense), componentType: 5126, count, type: 'VEC3' }) };
    return {
      POSITION: accessor({
        componentType: 5126,
        count,
        type: 'VEC3',
        sparse: {
          count: moved.length,
          indices: { bufferView: view(Uint32Array.from(moved)), componentType: 5125 },
          values: { bufferView: view(Float32Array.from(values)) },
        },
      }),
    };
  });

  const binary = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    binary.set(chunk, at);
    at += chunk.length;
  }

  const gltf: Record<string, unknown> = {
    asset: { version: '2.0', ...(options.testModel ? { extras: { cardea_test_model: options.testModel } } : {}) },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'root', children: [1, 2] },
      {
        name: 'face',
        mesh: 0,
        ...(skinned ? { skin: 0 } : {}),
        ...(options.translation ? { translation: options.translation } : {}),
      },
      {
        name: 'head',
        translation: [0, CENTER_Y, 0],
        ...(options.jawBone ? { children: skinned && eyeBand ? [3, 4, 5] : [3] } : {}),
      },
      ...(options.jawBone
        ? [{ name: 'Jaw', translation: [...FACE_MODEL_JAW], ...(options.jawBone === 'child' ? { children: [4] } : {}) }]
        : []),
      ...(options.jawBone === 'child'
        ? [{ name: 'lower_jaw', mesh: 0, translation: [0, -CENTER_Y - FACE_MODEL_JAW[1], -FACE_MODEL_JAW[2]] }]
        : []),
      ...(skinned && eyeBand
        ? [
            { name: options.eyeBones ? 'Eye_L' : 'Eyelid_Upper_L', translation: [-0.03, 0.03, 0.07] },
            { name: options.eyeBones ? 'Eye_R' : 'Eyelid_Upper_R', translation: [0.03, 0.03, 0.07] },
          ]
        : []),
    ],
    ...(skinned ? { skins: [{ joints: eyeBand ? [2, 3, 4, 5] : [2, 3], inverseBindMatrices: inverseBind }] } : {}),
    meshes: [
      {
        primitives: [{ attributes, indices: index, material: 0, targets }],
        extras: { targetNames: names },
      },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: options.color ?? [0.8, 0.55, 0.45, 1] } }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };
  if (options.vrm === 1) {
    gltf.extensionsUsed = ['VRMC_vrm'];
    gltf.extensions = {
      VRMC_vrm: {
        specVersion: '1.0',
        humanoid: { humanBones: { head: { node: 2 }, ...(options.jawBone ? { jaw: { node: 3 } } : {}) } },
        expressions: {
          preset: {
            aa: { morphTargetBinds: [{ node: 1, index: 0, weight: 1 }] },
            blink: {
              morphTargetBinds: [
                { node: 1, index: 1, weight: 1 },
                { node: 1, index: 2, weight: 1 },
              ],
            },
            happy: { morphTargetBinds: [{ node: 1, index: 3, weight: 0.8 }] },
          },
        },
      },
    };
  } else if (options.vrm === 0) {
    gltf.extensionsUsed = ['VRM'];
    gltf.extensions = {
      VRM: {
        humanoid: {
          humanBones: [{ bone: 'head', node: 2 }, ...(options.jawBone ? [{ bone: 'jaw', node: 3 }] : [])],
        },
        blendShapeMaster: {
          blendShapeGroups: [
            { presetName: 'a', binds: [{ mesh: 0, index: 0, weight: 100 }] },
            { presetName: 'blink', binds: [{ mesh: 0, index: 1, weight: 100 }] },
            { presetName: 'joy', binds: [{ mesh: 0, index: 3, weight: 50 }] },
          ],
        },
      },
    };
  }

  if (options.json) {
    (gltf.buffers as { byteLength: number; uri?: string }[])[0] = {
      byteLength: length,
      uri:
        options.json === 'external'
          ? 'head.bin'
          : `data:application/octet-stream;base64,${Buffer.from(binary).toString('base64')}`,
    };
    return new TextEncoder().encode(JSON.stringify(gltf));
  }
  return glbOf(gltf, binary);
}

/** Packs glTF JSON and its binary buffer into a GLB. */
export function glbOf(gltf: unknown, binary: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const json = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  json.set(text);
  const bin = new Uint8Array(Math.ceil(binary.length / 4) * 4);
  bin.set(binary);
  const total = 12 + 8 + json.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, json.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  dv.setUint32(20 + json.length, bin.length, true);
  dv.setUint32(24 + json.length, 0x004e4942, true);
  out.set(bin, 28 + json.length);
  return out;
}
