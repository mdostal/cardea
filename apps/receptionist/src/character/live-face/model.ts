// Reads a character's rigged 3D model (glTF 2.0 JSON, GLB or VRM; D70) into the plain mesh the live face
// draws on the Meet camera (PANT-3170). Cardea makes no art (D66): this only reads what a character maker
// supplied. Every node transform is baked in and morph targets are kept sparse, so the page only adds the few
// vertices each expression moves. Of the skeleton, the parts the motion moves are kept (body, neck, head, wings,
// ears, tail; PANT-4483), with up to four of them per vertex; every other bone goes with the part above it.

import { type RigPart, rigBones } from './rig.js';

/** Total vertices and triangles one live face may draw, so a huge model cannot stall the camera. */
export const LIVE_FACE_MAX_VERTICES = 300_000;
export const LIVE_FACE_MAX_TRIANGLES = 600_000;
/** A morph delta smaller than this (in model units) is dropped from the sparse target. */
const MORPH_EPSILON = 1e-7;
/** How far a jaw bone opens, and an eyelid bone closes, at a full jawOpen or blink (PANT-3455), in radians. */
export const JAW_BONE_TURN = (18 * Math.PI) / 180;
export const LID_BONE_TURN = (30 * Math.PI) / 180;
/** A skin weight below this does not move a vertex with its bone. */
const SKIN_EPSILON = 1e-3;
const EYE_TURN = (25 * Math.PI) / 180;
type BoneControl = 'jaw' | 'lids' | 'lookLeft' | 'lookRight' | 'lookUp' | 'lookDown';

/** A moving part: where it turns, and the part that carries it (its place in the list before it), or -1. */
export interface RigJoint {
  part: RigPart;
  parent: number;
  pivot: [number, number, number];
  /** For a wing or an ear: which way it reaches from where it turns, 1 to +X, -1 to -X; raising it follows. */
  out?: 1 | -1;
}

export interface FacePrimitive {
  /** Four joints per vertex: 0 stays still, n is `rig[n - 1]`. Left out when no part moves this mesh. */
  joints?: Uint8Array;
  /** How much each of the four counts, 0..255, together 255. */
  jointWeights?: Uint8Array;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  uvs?: Float32Array;
  /** Linear base colour factor, RGBA 0..1. */
  color: [number, number, number, number];
  /** Index into `FaceModel.textures` of the base colour texture. */
  texture?: number;
  alpha: 'opaque' | 'mask' | 'blend';
  alphaCutoff: number;
}

export interface FaceMorph {
  /** The morph target's name, from `extras.targetNames`, or `target<N>`. */
  name: string;
  primitive: number;
  /** Vertex indices this target moves, with three deltas per index. */
  indices: Uint32Array;
  deltas: Float32Array;
}

export interface FaceTexture {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: Uint8Array;
}

export interface FaceModel {
  primitives: FacePrimitive[];
  morphs: FaceMorph[];
  textures: FaceTexture[];
  /** VRM expressions by lower-case preset name (VRM 1.0 names; VRM 0.x names are mapped), as morph binds. */
  expressions: Record<string, { morph: number; weight: number }[]>;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** Where the humanoid head bone sits, when the model is a VRM with one. */
  head?: [number, number, number];
  /** Set when the model marks itself as a stand-in test model, such as the converted GNM head. */
  testModel?: string;
  /**
   * Morphs (indices into `morphs`) made from the model's jaw and eyelid bones rather than read from the file:
   * each is the bone's turn baked into the vertices it moves, for a model without face morphs (PANT-3455).
   */
  bones?: Partial<Record<BoneControl, number[]>>;
  /** The parts of the body that move, a carrying part always before what it carries. */
  rig?: RigJoint[];
}

export type FaceModelResult = { ok: true; model: FaceModel } | { ok: false; reason: string };

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
  };
}
interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  targets?: Record<string, number>[];
  extras?: { targetNames?: unknown };
}
interface GltfNode {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface Gltf {
  asset?: { version?: string; extras?: Record<string, unknown> };
  buffers?: { byteLength: number; uri?: string }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  accessors?: GltfAccessor[];
  meshes?: { primitives: GltfPrimitive[]; extras?: { targetNames?: unknown } }[];
  nodes?: GltfNode[];
  skins?: { joints?: number[] }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
  materials?: {
    pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number } };
    alphaMode?: string;
    alphaCutoff?: number;
  }[];
  textures?: { source?: number }[];
  images?: { bufferView?: number; mimeType?: string; uri?: string }[];
  extensions?: {
    VRMC_vrm?: {
      humanoid?: { humanBones?: Record<string, { node?: number }> };
      expressions?: {
        preset?: Record<string, { morphTargetBinds?: { node: number; index: number; weight: number }[] }>;
      };
    };
    VRM?: {
      humanoid?: { humanBones?: { bone?: string; node?: number }[] };
      blendShapeMaster?: {
        blendShapeGroups?: { presetName?: string; binds?: { mesh: number; index: number; weight: number }[] }[];
      };
    };
  };
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/** VRM 0.x preset names, mapped to the VRM 1.0 names the controls bind to. */
const VRM0_PRESETS: Record<string, string> = {
  joy: 'happy',
  angry: 'angry',
  sorrow: 'sad',
  fun: 'relaxed',
  surprised: 'surprised',
  a: 'aa',
  i: 'ih',
  u: 'ou',
  e: 'ee',
  o: 'oh',
  blink: 'blink',
  blink_l: 'blinkleft',
  blink_r: 'blinkright',
  lookup: 'lookup',
  lookdown: 'lookdown',
  lookleft: 'lookleft',
  lookright: 'lookright',
  neutral: 'neutral',
};

class ModelError extends Error {}

function fail(reason: string): never {
  throw new ModelError(reason);
}

/** Splits a GLB/VRM container into its JSON and binary chunk, or reads glTF JSON with embedded buffers. */
function container(bytes: Uint8Array): { gltf: Gltf; buffers: Uint8Array[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 12 && view.getUint32(0, true) === 0x46546c67) {
    if (view.getUint32(4, true) !== 2) fail('not a glTF 2.0 binary');
    const total = Math.min(view.getUint32(8, true), bytes.length);
    let offset = 12;
    let json: Gltf | undefined;
    let bin: Uint8Array | undefined;
    while (offset + 8 <= total) {
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      const start = offset + 8;
      if (start + length > total) fail('a GLB chunk runs past the end of the file');
      const chunk = bytes.subarray(start, start + length);
      if (type === 0x4e4f534a && json === undefined) json = JSON.parse(new TextDecoder().decode(chunk)) as Gltf;
      else if (type === 0x004e4942 && bin === undefined) bin = chunk;
      offset = start + length + ((4 - (length % 4)) % 4);
    }
    if (!json) fail('the GLB has no JSON chunk');
    const buffers = (json.buffers ?? []).map((buffer, i) => {
      if (i === 0 && buffer.uri === undefined) return bin ?? fail('the GLB has no binary chunk');
      return dataUri(buffer.uri);
    });
    return { gltf: json, buffers };
  }
  let gltf: Gltf;
  try {
    gltf = JSON.parse(new TextDecoder().decode(bytes)) as Gltf;
  } catch {
    fail('not glTF JSON');
  }
  return { gltf, buffers: (gltf.buffers ?? []).map((buffer) => dataUri(buffer.uri)) };
}

/** Only embedded buffers: a live face never reads a second file or the network. */
function dataUri(uri: string | undefined): Uint8Array {
  const match = uri === undefined ? null : /^data:[^;,]*;base64,(.*)$/s.exec(uri);
  if (!match?.[1]) fail('the model refers to a buffer outside the file');
  return new Uint8Array(Buffer.from(match[1], 'base64'));
}

function readComponent(view: DataView, offset: number, type: number, normalized: boolean): number {
  switch (type) {
    case 5126:
      return view.getFloat32(offset, true);
    case 5125:
      return view.getUint32(offset, true);
    case 5123: {
      const v = view.getUint16(offset, true);
      return normalized ? v / 65535 : v;
    }
    case 5122: {
      const v = view.getInt16(offset, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case 5121: {
      const v = view.getUint8(offset);
      return normalized ? v / 255 : v;
    }
    case 5120: {
      const v = view.getInt8(offset);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    default:
      return fail(`unsupported accessor component type ${type}`);
  }
}

function accessorReader(gltf: Gltf, buffers: Uint8Array[]) {
  const viewOf = (index: number) => {
    const bv = gltf.bufferViews?.[index] ?? fail(`missing buffer view ${index}`);
    const buffer = buffers[bv.buffer] ?? fail(`missing buffer ${bv.buffer}`);
    const start = bv.byteOffset ?? 0;
    if (start + bv.byteLength > buffer.length) fail('a buffer view runs past its buffer');
    return { bytes: buffer.subarray(start, start + bv.byteLength), stride: bv.byteStride };
  };
  return (index: number): { data: Float64Array; size: number } => {
    const acc = gltf.accessors?.[index] ?? fail(`missing accessor ${index}`);
    const size = COMPONENTS[acc.type] ?? fail(`unsupported accessor type ${acc.type}`);
    const width = COMPONENT_BYTES[acc.componentType] ?? fail(`unsupported component type ${acc.componentType}`);
    const data = new Float64Array(acc.count * size);
    if (acc.bufferView !== undefined) {
      const { bytes, stride } = viewOf(acc.bufferView);
      const step = stride ?? size * width;
      const base = acc.byteOffset ?? 0;
      if (acc.count > 0 && base + (acc.count - 1) * step + size * width > bytes.length) {
        fail('an accessor runs past its buffer view');
      }
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < acc.count; i++) {
        for (let c = 0; c < size; c++) {
          data[i * size + c] = readComponent(dv, base + i * step + c * width, acc.componentType, !!acc.normalized);
        }
      }
    }
    if (acc.sparse) {
      const { count, indices, values } = acc.sparse;
      const iv = viewOf(indices.bufferView);
      const vv = viewOf(values.bufferView);
      const iWidth = COMPONENT_BYTES[indices.componentType] ?? fail('bad sparse index type');
      const idv = new DataView(iv.bytes.buffer, iv.bytes.byteOffset, iv.bytes.byteLength);
      const vdv = new DataView(vv.bytes.buffer, vv.bytes.byteOffset, vv.bytes.byteLength);
      if ((indices.byteOffset ?? 0) + count * iWidth > iv.bytes.length) fail('sparse indices run past their view');
      if ((values.byteOffset ?? 0) + count * size * width > vv.bytes.length) fail('sparse values run past their view');
      for (let s = 0; s < count; s++) {
        const target = readComponent(idv, (indices.byteOffset ?? 0) + s * iWidth, indices.componentType, false);
        if (target >= acc.count) fail('a sparse index is out of range');
        for (let c = 0; c < size; c++) {
          data[target * size + c] = readComponent(
            vdv,
            (values.byteOffset ?? 0) + (s * size + c) * width,
            acc.componentType,
            !!acc.normalized,
          );
        }
      }
    }
    return { data, size };
  };
}

type Mat4 = number[];
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + row] ?? 0) * (b[col * 4 + k] ?? 0);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function localMatrix(node: GltfNode): Mat4 {
  if (node.matrix?.length === 16) return node.matrix;
  const [tx = 0, ty = 0, tz = 0] = node.translation ?? [];
  const [x = 0, y = 0, z = 0, w = 1] = node.rotation ?? [];
  const [sx = 1, sy = 1, sz = 1] = node.scale ?? [];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function computeNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = (indices[t] ?? 0) * 3;
    const b = (indices[t + 1] ?? 0) * 3;
    const c = (indices[t + 2] ?? 0) * 3;
    const ux = (positions[b] ?? 0) - (positions[a] ?? 0);
    const uy = (positions[b + 1] ?? 0) - (positions[a + 1] ?? 0);
    const uz = (positions[b + 2] ?? 0) - (positions[a + 2] ?? 0);
    const vx = (positions[c] ?? 0) - (positions[a] ?? 0);
    const vy = (positions[c + 1] ?? 0) - (positions[a + 1] ?? 0);
    const vz = (positions[c + 2] ?? 0) - (positions[a + 2] ?? 0);
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] = (normals[v] ?? 0) + nx;
      normals[v + 1] = (normals[v + 1] ?? 0) + ny;
      normals[v + 2] = (normals[v + 2] ?? 0) + nz;
    }
  }
  normalize(normals);
  return normals;
}

function normalize(vectors: Float32Array) {
  for (let i = 0; i + 2 < vectors.length; i += 3) {
    const x = vectors[i] ?? 0;
    const y = vectors[i + 1] ?? 0;
    const z = vectors[i + 2] ?? 0;
    const length = Math.hypot(x, y, z) || 1;
    vectors[i] = x / length;
    vectors[i + 1] = y / length;
    vectors[i + 2] = z / length;
  }
}

/** A bone the model's own face morphs may lack: a VRM humanoid jaw, or one found by its node name. */
const JAW_NAME = /jaw/i;
const NOT_JAW = /upper|mesh|geo/i;
/** An upper eyelid bone by its node name; a lower lid is left still so the eye shuts from above. */
const LID_NAME = /lid/i;
const NOT_LID = /low|bot|mesh|geo/i;

/**
 * The offset `w` times a turn about the model's left-right axis moves the point `p` around `pivot`. The model
 * faces +Z here, so a positive turn swings what is in front of the pivot down: a jaw opens, an eyelid shuts.
 */
function hingeDelta(
  p: [number, number, number],
  pivot: [number, number, number],
  turn: number,
  w: number,
  horizontal: boolean,
) {
  const y = p[1] - pivot[1];
  const z = p[2] - pivot[2];
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  if (horizontal) {
    const x = p[0] - pivot[0];
    return [(x * cos + z * sin - x) * w, 0, (z * cos - x * sin - z) * w] as const;
  }
  return [0, (y * cos - z * sin - y) * w, (y * sin + z * cos - z) * w] as const;
}

function textOf(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters from model metadata
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean ? clean.slice(0, max) : undefined;
}

function imageMime(bytes: Uint8Array): FaceTexture['mime'] | undefined {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
  return undefined;
}

function parse(bytes: Uint8Array): FaceModel {
  const { gltf, buffers } = container(bytes);
  if (gltf.asset?.version !== undefined && !gltf.asset.version.startsWith('2.')) fail('not glTF 2.0');
  const read = accessorReader(gltf, buffers);
  const vrm0 = gltf.extensions?.VRM !== undefined;

  // Images become textures by their checked bytes, never by a claimed type; anything else is left untextured.
  const textureSlots = new Map<number, number>();
  const textures: FaceTexture[] = [];
  const textureFor = (index: number | undefined): number | undefined => {
    if (index === undefined) return undefined;
    if (textureSlots.has(index)) return textureSlots.get(index);
    const source = gltf.textures?.[index]?.source;
    const image = source === undefined ? undefined : gltf.images?.[source];
    let data: Uint8Array | undefined;
    try {
      if (image?.bufferView !== undefined) {
        const bv = gltf.bufferViews?.[image.bufferView];
        const buffer = bv ? buffers[bv.buffer] : undefined;
        if (bv && buffer) data = buffer.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
      } else if (image?.uri) {
        data = dataUri(image.uri);
      }
    } catch {
      data = undefined;
    }
    const mime = data ? imageMime(data) : undefined;
    const slot = data && mime ? textures.push({ mime, bytes: data }) - 1 : undefined;
    textureSlots.set(index, slot as number);
    return slot;
  };

  const primitives: FacePrimitive[] = [];
  const morphs: FaceMorph[] = [];
  /** For VRM binds: the morphs of each mesh by target index, and the nodes that draw each mesh. */
  const meshMorphs = new Map<number, Map<number, number[]>>();
  const nodeMesh = new Map<number, number>();
  let vertices = 0;
  let triangles = 0;

  const nodes = gltf.nodes ?? [];
  const seen = new Set<number>();
  const headNode =
    gltf.extensions?.VRMC_vrm?.humanoid?.humanBones?.head?.node ??
    gltf.extensions?.VRM?.humanoid?.humanBones?.find((bone) => bone.bone === 'head')?.node;
  const parentOf = new Map<number, number>();
  const worldOf = new Map<number, Mat4>();
  const meshNodes: { index: number; node: GltfNode; world: Mat4 }[] = [];
  const visit = (index: number, parent: Mat4) => {
    if (seen.has(index)) fail('the node tree has a cycle');
    seen.add(index);
    const node = nodes[index] ?? fail(`missing node ${index}`);
    const world = multiply(parent, localMatrix(node));
    worldOf.set(index, world);
    if (node.mesh !== undefined) meshNodes.push({ index, node, world });
    for (const child of node.children ?? []) {
      parentOf.set(child, index);
      visit(child, world);
    }
  };
  const scene = gltf.scenes?.[gltf.scene ?? 0];
  const roots = scene?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i)));
  for (const root of roots) visit(root, IDENTITY);
  const placeOf = (index: number): [number, number, number] | undefined => {
    const world = worldOf.get(index);
    if (!world) return undefined;
    const [x = 0, y = 0, z = 0] = world.slice(12, 15);
    if (![x, y, z].every(Number.isFinite)) fail('a bone position is not a number');
    return vrm0 ? [-x, y, -z] : [x, y, z];
  };
  const head = headNode === undefined ? undefined : placeOf(headNode);
  /** Whether `bone` is `index` or one of its ancestors. */
  const carries = (bone: number, index: number | undefined) => {
    for (let at = index; at !== undefined; at = parentOf.get(at)) if (at === bone) return true;
    return false;
  };

  // The jaw and upper eyelid bones (PANT-3455): a VRM's humanoid jaw, else the first node named for one.
  const named = (wanted: RegExp, not: RegExp) =>
    [...worldOf.keys()].filter((i) => {
      const name = nodes[i]?.name ?? '';
      return nodes[i]?.mesh === undefined && wanted.test(name) && !not.test(name);
    });
  const jawNode =
    gltf.extensions?.VRMC_vrm?.humanoid?.humanBones?.jaw?.node ??
    gltf.extensions?.VRM?.humanoid?.humanBones?.find((bone) => bone.bone === 'jaw')?.node ??
    named(JAW_NAME, NOT_JAW)[0];
  const lidNodes = named(LID_NAME, NOT_LID).filter(
    (i) => !named(LID_NAME, NOT_LID).some((o) => o !== i && carries(o, i)),
  );
  const headJoint = headNode ?? named(/(^|[^a-z])head$/i, /mesh|geo/i)[0];
  const depthOf = (index: number) => {
    let depth = 0;
    for (let at = parentOf.get(index); at !== undefined; at = parentOf.get(at)) depth += 1;
    return depth;
  };
  const human = (name: string) =>
    gltf.extensions?.VRMC_vrm?.humanoid?.humanBones?.[name]?.node ??
    gltf.extensions?.VRM?.humanoid?.humanBones?.find((bone) => bone.bone === name)?.node;
  // A VRM says which bone is which; any other model by the names of its bones.
  const byPart = new Map<RigPart, number | undefined>(
    [
      ...rigBones(
        [...worldOf.keys()]
          .filter((i) => nodes[i]?.mesh === undefined)
          .map((node) => ({ node, name: nodes[node]?.name ?? '', depth: depthOf(node) })),
      ),
    ].map(([part, bone]) => [part, bone.node]),
  );
  for (const [part, node] of [
    ['body', human('chest') ?? human('spine')],
    ['neck', human('neck')],
    ['head', headJoint],
  ] as const)
    if (node !== undefined) byPart.set(part, node);
  const partNodes = [...byPart];
  /** The moving parts by node, a carrying part before what it carries. */
  const rigNodes = partNodes
    .filter((entry): entry is [RigPart, number] => entry[1] !== undefined && worldOf.has(entry[1]))
    .filter(([, node], i, list) => list.findIndex(([, other]) => other === node) === i)
    .sort((a, b) => depthOf(a[1]) - depthOf(b[1]));
  /** The part that moves `index`: its own, or the nearest above it; 0 when nothing does, else 1 + its place. */
  const partOf = (index: number | undefined) => {
    for (let at = index; at !== undefined; at = parentOf.get(at)) {
      const place = rigNodes.findIndex(([, node]) => node === at);
      if (place >= 0) return place + 1;
    }
    return 0;
  };
  const rig: RigJoint[] = rigNodes.map(([part, node]) => ({
    part,
    parent: partOf(parentOf.get(node)) - 1,
    pivot: placeOf(node) ?? [0, 0, 0],
  }));
  const eyes = ['leftEye', 'rightEye']
    .map(
      (side) =>
        gltf.extensions?.VRMC_vrm?.humanoid?.humanBones?.[side]?.node ??
        gltf.extensions?.VRM?.humanoid?.humanBones?.find((bone) => bone.bone === side)?.node,
    )
    .filter((i): i is number => i !== undefined);
  const eyeNodes = eyes.length
    ? eyes
    : named(/(?:left|right|(?:^|[_. -])[lr])[_ .-]?eye$|eye[_ .-]?(?:left|right|l|r)$/i, /lid|brow|mesh|geo/i).slice(
        0,
        2,
      );
  const turnBones: { kind: BoneControl; node: number; pivot: [number, number, number]; turn: number }[] = [];
  for (const [kind, list, turn] of [
    ['jaw', jawNode === undefined ? [] : [jawNode], JAW_BONE_TURN],
    ['lids', lidNodes, LID_BONE_TURN],
    ['lookLeft', eyeNodes, EYE_TURN],
    ['lookRight', eyeNodes, -EYE_TURN],
    ['lookUp', eyeNodes, -EYE_TURN],
    ['lookDown', eyeNodes, EYE_TURN],
  ] as const) {
    for (const node of list) {
      const pivot = placeOf(node);
      if (pivot) turnBones.push({ kind, node, pivot, turn });
    }
  }
  const bones: NonNullable<FaceModel['bones']> = {};

  const addMesh = (meshIndex: number, world: Mat4, nodeIndex: number, skin: number | undefined) => {
    const mesh = gltf.meshes?.[meshIndex] ?? fail(`missing mesh ${meshIndex}`);
    const byTarget = meshMorphs.get(meshIndex) ?? new Map<number, number[]>();
    meshMorphs.set(meshIndex, byTarget);
    for (const prim of mesh.primitives) {
      if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined) continue;
      const pos = read(prim.attributes.POSITION);
      const count = pos.data.length / 3;
      vertices += count;
      if (vertices > LIVE_FACE_MAX_VERTICES) fail(`more than ${LIVE_FACE_MAX_VERTICES} vertices`);
      const indices =
        prim.indices === undefined
          ? Uint32Array.from({ length: count }, (_, i) => i)
          : Uint32Array.from(read(prim.indices).data);
      for (const index of indices) if (index >= count) fail('a triangle index is out of range');
      triangles += Math.floor(indices.length / 3);
      if (triangles > LIVE_FACE_MAX_TRIANGLES) fail(`more than ${LIVE_FACE_MAX_TRIANGLES} triangles`);

      const transform = (x: number, y: number, z: number, w: number): [number, number, number] => {
        let ox = (world[0] ?? 0) * x + (world[4] ?? 0) * y + (world[8] ?? 0) * z + (world[12] ?? 0) * w;
        const oy = (world[1] ?? 0) * x + (world[5] ?? 0) * y + (world[9] ?? 0) * z + (world[13] ?? 0) * w;
        let oz = (world[2] ?? 0) * x + (world[6] ?? 0) * y + (world[10] ?? 0) * z + (world[14] ?? 0) * w;
        // VRM 0.x models face -Z; turn them to face the camera like VRM 1.0 and plain glTF.
        if (vrm0) {
          ox = -ox;
          oz = -oz;
        }
        return [ox, oy, oz];
      };
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions.set(transform(pos.data[i * 3] ?? 0, pos.data[i * 3 + 1] ?? 0, pos.data[i * 3 + 2] ?? 0, 1), i * 3);
      }
      if (!positions.every(Number.isFinite)) fail('a vertex position is not a number');
      let normals: Float32Array;
      if (prim.attributes.NORMAL !== undefined) {
        const nor = read(prim.attributes.NORMAL);
        normals = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          normals.set(transform(nor.data[i * 3] ?? 0, nor.data[i * 3 + 1] ?? 0, nor.data[i * 3 + 2] ?? 0, 0), i * 3);
        }
        normalize(normals);
      } else {
        normals = computeNormals(positions, indices);
      }
      const uvs =
        prim.attributes.TEXCOORD_0 === undefined ? undefined : Float32Array.from(read(prim.attributes.TEXCOORD_0).data);
      const material = prim.material === undefined ? undefined : gltf.materials?.[prim.material];
      const [r = 1, g = 1, b = 1, a = 1] = material?.pbrMetallicRoughness?.baseColorFactor ?? [];
      const texture = uvs ? textureFor(material?.pbrMetallicRoughness?.baseColorTexture?.index) : undefined;
      const alphaMode = material?.alphaMode === 'MASK' ? 'mask' : material?.alphaMode === 'BLEND' ? 'blend' : 'opaque';
      const primitive = primitives.length;
      primitives.push({
        positions,
        normals,
        indices,
        ...(uvs && uvs.length === count * 2 ? { uvs } : {}),
        color: [r, g, b, a],
        ...(texture === undefined ? {} : { texture }),
        alpha: alphaMode,
        alphaCutoff: material?.alphaCutoff ?? 0.5,
      });

      const names = Array.isArray(prim.extras?.targetNames)
        ? prim.extras.targetNames
        : Array.isArray(mesh.extras?.targetNames)
          ? mesh.extras.targetNames
          : [];
      (prim.targets ?? []).forEach((target, t) => {
        if (target.POSITION === undefined) return;
        const delta = read(target.POSITION).data;
        if (delta.length !== count * 3) fail('a morph target does not match its mesh');
        const moved: number[] = [];
        const deltas: number[] = [];
        for (let i = 0; i < count; i++) {
          const [dx, dy, dz] = transform(delta[i * 3] ?? 0, delta[i * 3 + 1] ?? 0, delta[i * 3 + 2] ?? 0, 0);
          if (Math.abs(dx) > MORPH_EPSILON || Math.abs(dy) > MORPH_EPSILON || Math.abs(dz) > MORPH_EPSILON) {
            moved.push(i);
            deltas.push(dx, dy, dz);
          }
        }
        const id = morphs.length;
        morphs.push({
          name: textOf(names[t], 64) ?? `target${t}`,
          primitive,
          indices: Uint32Array.from(moved),
          deltas: Float32Array.from(deltas),
        });
        byTarget.set(t, [...(byTarget.get(t) ?? []), id]);
      });

      // Each jaw or eyelid bone as a morph: the vertices it (or a bone under it) carries, turned about it.
      const joints = skin === undefined ? undefined : gltf.skins?.[skin]?.joints;
      const skinSets: { joints: Float64Array; weights: Float64Array }[] = [];
      if (joints) {
        for (let k = 0; prim.attributes[`JOINTS_${k}`] !== undefined; k++) {
          const weightsAt = prim.attributes[`WEIGHTS_${k}`];
          if (weightsAt === undefined) break;
          const j = read(prim.attributes[`JOINTS_${k}`] as number);
          const w = read(weightsAt);
          if (j.size !== 4 || w.size !== 4 || j.data.length !== count * 4 || w.data.length !== count * 4) break;
          skinSets.push({ joints: j.data, weights: w.data });
        }
      }
      const weightsFor = (jointNode: number) => {
        const weights = new Float32Array(count);
        if (joints && skinSets.length > 0) {
          const moves = joints.map((joint) => carries(jointNode, joint));
          for (const set of skinSets) {
            for (let i = 0; i < count * 4; i++) {
              if (moves[set.joints[i] ?? -1]) weights[i >> 2] = (weights[i >> 2] ?? 0) + (set.weights[i] ?? 0);
            }
          }
        } else if (skin === undefined && carries(jointNode, nodeIndex)) {
          weights.fill(1);
        }
        return weights;
      };
      const part = primitives[primitive];
      if (rig.length > 0 && part) {
        const own = joints && skinSets.length > 0 ? undefined : skin === undefined ? partOf(nodeIndex) : 0;
        const slots = (joints ?? []).map((joint) => partOf(joint));
        const at = new Uint8Array(count * 4);
        const by = new Uint8Array(count * 4);
        const sums = new Float32Array(rig.length + 1);
        let moves = false;
        for (let i = 0; i < count; i++) {
          sums.fill(0);
          if (own !== undefined) sums[own] = 1;
          else
            for (const set of skinSets)
              for (let k = i * 4; k < i * 4 + 4; k++) {
                const slot = slots[set.joints[k] ?? -1] ?? 0;
                sums[slot] = (sums[slot] ?? 0) + (set.weights[k] ?? 0);
              }
          // The four that count most, as bytes that add up to 255.
          const top = [...sums.keys()]
            .filter((slot) => (sums[slot] ?? 0) >= SKIN_EPSILON)
            .sort((a, b) => (sums[b] ?? 0) - (sums[a] ?? 0))
            .slice(0, 4);
          const total = top.reduce((sum, slot) => sum + (sums[slot] ?? 0), 0);
          let left = 255;
          top.forEach((slot, k) => {
            const share = Math.min(left, Math.round(((sums[slot] ?? 0) / total) * 255));
            at[i * 4 + k] = slot;
            by[i * 4 + k] = share;
            left -= share;
            if (slot > 0) moves = true;
          });
          by[i * 4] = (by[i * 4] ?? 0) + left;
        }
        if (moves) {
          part.joints = at;
          part.jointWeights = by;
        }
      }
      for (const bone of turnBones) {
        const weights = weightsFor(bone.node);
        const horizontal = bone.kind === 'lookLeft' || bone.kind === 'lookRight';
        const moved: number[] = [];
        const deltas: number[] = [];
        for (let i = 0; i < count; i++) {
          const w = Math.min(weights[i] ?? 0, 1);
          if (w < SKIN_EPSILON) continue;
          const p: [number, number, number] = [
            positions[i * 3] ?? 0,
            positions[i * 3 + 1] ?? 0,
            positions[i * 3 + 2] ?? 0,
          ];
          const [dx, dy, dz] = hingeDelta(p, bone.pivot, bone.turn, w, horizontal);
          if (Math.abs(dx) > MORPH_EPSILON || Math.abs(dy) > MORPH_EPSILON || Math.abs(dz) > MORPH_EPSILON) {
            moved.push(i);
            deltas.push(dx, dy, dz);
          }
        }
        if (moved.length === 0) continue;
        const list = bones[bone.kind] ?? [];
        list.push(morphs.length);
        bones[bone.kind] = list;
        morphs.push({
          name: `${bone.kind === 'lids' ? 'eyelid' : bone.kind} bone ${textOf(nodes[bone.node]?.name, 48) ?? bone.node}`,
          primitive,
          indices: Uint32Array.from(moved),
          deltas: Float32Array.from(deltas),
        });
      }
    }
  };

  for (const { index, node, world } of meshNodes) {
    if (node.mesh === undefined) continue;
    nodeMesh.set(index, node.mesh);
    // A skinned mesh is drawn at its bind pose, which glTF places in model space.
    addMesh(node.mesh, node.skin === undefined ? world : IDENTITY, index, node.skin);
  }
  if (primitives.length === 0) fail('the model has no triangle mesh');

  const expressions: FaceModel['expressions'] = {};
  const bindsFor = (meshIndex: number | undefined, target: number, weight: number) =>
    meshIndex === undefined ? [] : (meshMorphs.get(meshIndex)?.get(target) ?? []).map((morph) => ({ morph, weight }));
  const vrm1 = gltf.extensions?.VRMC_vrm?.expressions?.preset;
  if (vrm1) {
    for (const [name, expression] of Object.entries(vrm1)) {
      const binds = (expression.morphTargetBinds ?? []).flatMap((bind) =>
        bindsFor(nodeMesh.get(bind.node), bind.index, Math.min(Math.max(bind.weight, 0), 1)),
      );
      if (binds.length > 0) expressions[name.toLowerCase()] = binds;
    }
  }
  for (const group of gltf.extensions?.VRM?.blendShapeMaster?.blendShapeGroups ?? []) {
    const name = VRM0_PRESETS[group.presetName?.toLowerCase() ?? ''];
    if (!name || expressions[name]) continue;
    const binds = (group.binds ?? []).flatMap((bind) =>
      bindsFor(bind.mesh, bind.index, Math.min(Math.max(bind.weight / 100, 0), 1)),
    );
    if (binds.length > 0) expressions[name] = binds;
  }

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of primitives) {
    for (let i = 0; i + 2 < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = positions[i + k] ?? 0;
        if (v < (min[k] ?? v)) min[k] = v;
        if (v > (max[k] ?? v)) max[k] = v;
      }
    }
  }
  // Which way each wing and ear reaches, by the middle of what it moves: a figure seen from the side has both
  // wings on the same side of the picture.
  rig.forEach((joint, place) => {
    if (!/^(wing|ear)/.test(joint.part)) return;
    let reach = 0;
    for (const { positions, joints, jointWeights } of primitives)
      if (joints && jointWeights)
        for (let k = 0; k < joints.length; k++)
          if (joints[k] === place + 1)
            reach += (jointWeights[k] ?? 0) * ((positions[(k >> 2) * 3] ?? 0) - joint.pivot[0]);
    joint.out = reach < 0 ? -1 : 1;
  });
  const testModel = textOf(gltf.asset?.extras?.cardea_test_model, 120);
  return {
    primitives,
    morphs,
    textures,
    expressions,
    bounds: { min, max },
    ...(head ? { head } : {}),
    ...(testModel ? { testModel } : {}),
    ...(primitives.some((p) => p.joints) ? { rig } : {}),
    ...(Object.keys(bones).length ? { bones } : {}),
  };
}

/** Reads a model's bytes into a live-face mesh, or says in a few words why it cannot be drawn. */
export function readFaceModel(bytes: Uint8Array): FaceModelResult {
  try {
    return { ok: true, model: parse(bytes) };
  } catch (error) {
    if (error instanceof ModelError) return { ok: false, reason: error.message };
    if (error instanceof SyntaxError) return { ok: false, reason: 'the model JSON does not parse' };
    if (error instanceof RangeError) return { ok: false, reason: 'the model data runs past its buffers' };
    throw error;
  }
}
