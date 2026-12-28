// The website's 3D face (PANT-3713): Doorway, Cardea's default character (D66), built in code as a small glTF
// model so the operator UI's own 3D face code (`openFaceScene`) can move it. Nothing is drawn by hand and no
// file is loaded: the shapes are the Doorway Voice logo's (the arch and its three voice bars) with eyes and
// brows added, on the logo's 64-unit grid. Its morphs carry ARKit names, so the shared face driver's controls
// bind to them as they would to any imported model: blinks, wide eyes, brows, a smile and a mouth whose bars
// open, narrow and widen with the voice.

/** A point on the logo's grid: x to the right, y downwards, both 0..64; z towards the viewer. */
type Point = readonly [number, number, number];

/** How one morph moves a vertex of a part: the offset on the logo's grid, or none. */
type Morph = (at: Point) => Point | undefined;

interface Part {
  name: string;
  /** Linear RGB, as glTF wants it. */
  color: readonly [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
  /** The morphs this part has, by name, each with its vertex offsets in model units. */
  morphs: Map<string, number[]>;
}

/** The logo's grid in model units: centred on the face, y up, one model unit for the whole height. */
const UNIT = 1 / 64;
const toModel = ([x, y, z]: Point): Point => [(x - 32) * UNIT, (36 - y) * UNIT, z * UNIT];
const delta = ([x, y, z]: Point): Point => [x * UNIT, -y * UNIT, z * UNIT];

/** sRGB hex to linear RGB. */
function linear(hex: string): [number, number, number] {
  const channel = (at: number) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

function part(name: string, hex: string): Part {
  return { name, color: linear(hex), positions: [], normals: [], indices: [], morphs: new Map() };
}

/** Adds one flat quad (corners in order round its front) with the morphs that move its corners. */
function quad(into: Part, corners: readonly Point[], morphs: Record<string, Morph>) {
  const [a, b, c] = corners.map(toModel) as [Point, Point, Point, Point];
  const u: Point = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v: Point = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: Point = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length = Math.hypot(n[0], n[1], n[2]) || 1;
  const first = into.positions.length / 3;
  for (const corner of corners) {
    into.positions.push(...toModel(corner));
    into.normals.push((n[0] ?? 0) / length, (n[1] ?? 0) / length, (n[2] ?? 0) / length);
    for (const [morph, move] of Object.entries(morphs)) {
      const list = into.morphs.get(morph) ?? [];
      list.push(...delta(move(corner) ?? [0, 0, 0]));
      into.morphs.set(morph, list);
    }
  }
  into.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}

/** A box from (x0, y0) to (x1, y1) on the grid, `depth` deep from z 0 towards the viewer. */
function box(into: Part, x0: number, y0: number, x1: number, y1: number, depth: number, morphs: Record<string, Morph>) {
  const z0 = 0;
  const z1 = depth;
  const p = (x: number, y: number, z: number): Point => [x, y, z];
  // Front, back, top, bottom, left, right; each wound anticlockwise seen from outside (y runs down on the grid).
  quad(into, [p(x0, y1, z1), p(x1, y1, z1), p(x1, y0, z1), p(x0, y0, z1)], morphs);
  quad(into, [p(x1, y1, z0), p(x0, y1, z0), p(x0, y0, z0), p(x1, y0, z0)], morphs);
  quad(into, [p(x0, y0, z1), p(x1, y0, z1), p(x1, y0, z0), p(x0, y0, z0)], morphs);
  quad(into, [p(x0, y1, z0), p(x1, y1, z0), p(x1, y1, z1), p(x0, y1, z1)], morphs);
  quad(into, [p(x0, y1, z0), p(x0, y1, z1), p(x0, y0, z1), p(x0, y0, z0)], morphs);
  quad(into, [p(x1, y1, z1), p(x1, y1, z0), p(x1, y0, z0), p(x1, y0, z1)], morphs);
}

/** The arch's middle line: up the left side, over the top, down the right (the logo's path). */
function archLine(steps: number): [number, number][] {
  const line: [number, number][] = [];
  for (let i = 0; i <= 6; i++) line.push([11, 57 - (27 * i) / 6]);
  for (let i = 1; i < steps; i++) {
    const angle = Math.PI - (Math.PI * i) / steps;
    line.push([32 + 21 * Math.cos(angle), 30 - 21 * Math.sin(angle)]);
  }
  for (let i = 0; i <= 6; i++) line.push([53, 30 + (27 * i) / 6]);
  return line;
}

/** The arch, swept as a square tube 5.5 wide (the logo's stroke) and 6 deep. */
function arch(into: Part) {
  const line = archLine(24);
  const half = 2.75;
  const rings = line.map(([x, y], i) => {
    const [px, py] = line[Math.max(i - 1, 0)] ?? [x, y];
    const [nx, ny] = line[Math.min(i + 1, line.length - 1)] ?? [x, y];
    const tx = nx - px;
    const ty = ny - py;
    const t = Math.hypot(tx, ty) || 1;
    // The side of the line away from the arch's middle.
    const ox = (ty / t) * half;
    const oy = (-tx / t) * half;
    return [
      [x - ox, y - oy, 6],
      [x + ox, y + oy, 6],
      [x + ox, y + oy, 0],
      [x - ox, y - oy, 0],
    ] as Point[];
  });
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] as Point[];
    const b = rings[i + 1] as Point[];
    for (let side = 0; side < 4; side++) {
      const next = (side + 1) % 4;
      quad(into, [a[side] as Point, b[side] as Point, b[next] as Point, a[next] as Point], {});
    }
  }
}

/** The plate inside the arch, behind the face: a fan from the doorway's middle to its inner edge. */
function plate(into: Part) {
  const line = archLine(24);
  const middle: Point = [32, 40, 0.5];
  const first = into.positions.length / 3;
  into.positions.push(...toModel(middle));
  into.normals.push(0, 0, 1);
  for (const [x, y] of line) {
    into.positions.push(...toModel([x, y, 0.5]));
    into.normals.push(0, 0, 1);
  }
  for (let i = 1; i < line.length; i++) into.indices.push(first, first + i + 1, first + i);
  // The bottom edge, closing the doorway.
  into.indices.push(first, first + 1, first + line.length);
}

const EYE_Y: [number, number] = [22, 30];
const BROW_Y: [number, number] = [17.5, 19.5];

/** Every morph name this model has, as the face controls read them (ARKit). */
export const DOORWAY_MORPHS = [
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeWideLeft',
  'eyeWideRight',
  'browInnerUp',
  'browDownLeft',
  'browDownRight',
  'mouthSmileLeft',
  'mouthSmileRight',
  'jawOpen',
  'mouthPucker',
  'mouthStretchLeft',
  'mouthStretchRight',
] as const;

/** The parts of Doorway's head, with their morphs. `dark` draws the arch in the logo's on-dark colour. */
function doorwayParts(dark: boolean): Part[] {
  const archPart = part('arch', dark ? '#ECEFEF' : '#2B3A4A');
  arch(archPart);
  const platePart = part('plate', '#1E242B');
  plate(platePart);

  const eyes = part('eyes', '#F2F5F7');
  const eyeMiddle = (EYE_Y[0] + EYE_Y[1]) / 2;
  for (const [x, side] of [
    [22, 'Left'],
    [37, 'Right'],
  ] as const) {
    box(eyes, x, EYE_Y[0], x + 5, EYE_Y[1], 2, {
      [`eyeBlink${side}`]: ([, y]) => [0, (eyeMiddle - y) * 0.88, 0],
      [`eyeWide${side}`]: ([, y]) => [0, (y - eyeMiddle) * 0.35, 0],
      [`eyeBlink${side === 'Left' ? 'Right' : 'Left'}`]: () => undefined,
      [`eyeWide${side === 'Left' ? 'Right' : 'Left'}`]: () => undefined,
    });
  }

  const brows = part('brows', '#F2F5F7');
  for (const [x0, x1, side, inner] of [
    [21, 27, 'Left', 27],
    [37, 43, 'Right', 37],
  ] as const) {
    const nearInner = (x: number) => 1 - Math.abs(x - inner) / 6;
    box(brows, x0, BROW_Y[0], x1, BROW_Y[1], 1.5, {
      browInnerUp: ([x]) => [0, -1.5 - 1.5 * nearInner(x), 0],
      [`browDown${side}`]: ([x]) => [0, 2.6 * nearInner(x) - 0.4, 0],
      [`browDown${side === 'Left' ? 'Right' : 'Left'}`]: () => undefined,
    });
  }

  // The three voice bars are the mouth: teal, amber, teal, in the logo's on-dark colours (the plate is dark), resting at 6, 10 and 6 high.
  const mouthMiddle = 46;
  const bars = [
    { x: 19, rest: 6, open: 5, color: '#6CC0BE', name: 'mouth-left', side: -1 },
    { x: 29, rest: 10, open: 9, color: '#F0B84A', name: 'mouth-middle', side: 0 },
    { x: 39, rest: 6, open: 5, color: '#6CC0BE', name: 'mouth-right', side: 1 },
  ];
  const mouth = bars.map((bar) => {
    const p = part(bar.name, bar.color);
    box(p, bar.x, mouthMiddle - bar.rest / 2, bar.x + 6, mouthMiddle + bar.rest / 2, 3, {
      jawOpen: ([, y]) => [0, y < mouthMiddle ? -bar.open / 2 : bar.open / 2, 0],
      mouthPucker: () => [-bar.side * 2.5, 0, 0],
      mouthStretchLeft: () => (bar.side < 0 ? [-2, 0, 0] : [0, 0, 0]),
      mouthStretchRight: () => (bar.side > 0 ? [2, 0, 0] : [0, 0, 0]),
      // A smile lifts the outer bars and leaves the middle one where it is.
      mouthSmileLeft: () => (bar.side < 0 ? [0, -3, 0] : [0, 0, 0]),
      mouthSmileRight: () => (bar.side > 0 ? [0, -3, 0] : [0, 0, 0]),
    });
    return p;
  });
  return [platePart, archPart, eyes, brows, ...mouth];
}

/** Packs glTF JSON and its binary buffer into a GLB (the same packing the receptionist's tests use). */
function glbOf(gltf: unknown, binary: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(gltf));
  const json = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  json.set(text);
  const bin = new Uint8Array(Math.ceil(binary.length / 4) * 4);
  bin.set(binary);
  const total = 12 + 8 + json.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  view.setUint32(20 + json.length, bin.length, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  out.set(bin, 28 + json.length);
  return out;
}

/** Doorway's head as GLB bytes, for `openFaceScene`. */
export function doorwayModel(dark = false): ArrayBuffer {
  const parts = doorwayParts(dark);
  const chunks: Uint8Array[] = [];
  const bufferViews: Record<string, number>[] = [];
  const accessors: Record<string, unknown>[] = [];
  let length = 0;
  const view = (array: Float32Array | Uint16Array, target: number) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, target });
    chunks.push(padded);
    length += padded.length;
    return bufferViews.length - 1;
  };
  const vec3 = (values: number[]) => {
    const array = new Float32Array(values);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < array.length; i++) {
      const axis = i % 3;
      min[axis] = Math.min(min[axis] ?? 0, array[i] ?? 0);
      max[axis] = Math.max(max[axis] ?? 0, array[i] ?? 0);
    }
    accessors.push({
      bufferView: view(array, 34962),
      componentType: 5126,
      count: array.length / 3,
      type: 'VEC3',
      min,
      max,
    });
    return accessors.length - 1;
  };

  const meshes = parts.map((p) => {
    const names = [...p.morphs.keys()];
    const indices = new Uint16Array(p.indices);
    accessors.push({ bufferView: view(indices, 34963), componentType: 5123, count: indices.length, type: 'SCALAR' });
    const index = accessors.length - 1;
    const primitive: Record<string, unknown> = {
      attributes: { POSITION: vec3(p.positions), NORMAL: vec3(p.normals) },
      indices: index,
      material: parts.indexOf(p),
    };
    if (names.length > 0) primitive.targets = names.map((name) => ({ POSITION: vec3(p.morphs.get(name) ?? []) }));
    return {
      name: p.name,
      primitives: [primitive],
      ...(names.length > 0 ? { weights: names.map(() => 0), extras: { targetNames: names } } : {}),
    };
  });

  const binary = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    binary.set(chunk, at);
    at += chunk.length;
  }
  const gltf = {
    asset: { version: '2.0', generator: 'Cardea website: Doorway, the default character' },
    scene: 0,
    scenes: [{ nodes: parts.map((_, i) => i) }],
    nodes: parts.map((p, i) => ({ name: p.name, mesh: i })),
    meshes,
    materials: parts.map((p) => ({
      name: p.name,
      pbrMetallicRoughness: { baseColorFactor: [...p.color, 1], metallicFactor: 0, roughnessFactor: 0.6 },
      doubleSided: true,
    })),
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors,
  };
  const glb = glbOf(gltf, binary);
  return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
}
