// A tiny VRM 1.0 character for the live face's browser test (PANT-3421), built in the test so no art is
// downloaded into the repo: a humanoid skeleton in a T-pose with boxes for the torso, neck, head and arms, two
// dark eyes, and a red mouth that is flat (no area) until the `aa` expression opens it. The mouth is unlit
// pure red, so the test measures how open it is by counting red pixels on the page.
import { glbOf } from '../../receptionist/test/support/face-model.js';

type Vec3 = [number, number, number];

/** The mouth's colour, unlit, so the page draws exactly this where the mouth is open. */
export const MOUTH_RGB: Vec3 = [255, 0, 0];

interface Primitive {
  positions: number[];
  normals: number[];
  indices: number[];
  material: number;
  /** One morph target: a position offset per vertex. */
  target?: number[];
}

/** An axis-aligned box of size `s` centred on `c`. */
function box(c: Vec3, s: Vec3, material: number): Primitive {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const faces: [Vec3, Vec3, Vec3][] = [
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [-1, 0, 0],
      [0, 1, 0],
      [0, 0, -1],
    ],
    [
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 0],
    ],
    [
      [0, -1, 0],
      [0, 0, -1],
      [1, 0, 0],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [-1, 0, 0],
      [0, 1, 0],
    ],
  ];
  for (const [n, u, v] of faces) {
    const base = positions.length / 3;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      for (let k = 0; k < 3; k++) {
        const half = (s[k] ?? 0) / 2;
        positions.push((c[k] ?? 0) + (n[k] ?? 0) * half + (u[k] ?? 0) * a * half + (v[k] ?? 0) * b * half);
      }
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices, material };
}

/** The mouth: a quad facing the camera with no height; `aa` drops its lower edge. */
function mouth(c: Vec3, width: number, open: number): Primitive {
  const [x, y, z] = c;
  const w = width / 2;
  return {
    positions: [x - w, y, z, x + w, y, z, x + w, y, z, x - w, y, z],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    material: 2,
    target: [0, -open, 0, 0, -open, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** Builds the character's VRM 1.0 bytes. */
export function vrmBustBytes(): Uint8Array {
  const chunks: Uint8Array[] = [];
  const bufferViews: { buffer: 0; byteOffset: number; byteLength: number }[] = [];
  const accessors: Record<string, unknown>[] = [];
  let length = 0;
  const view = (array: Float32Array | Uint16Array) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    chunks.push(padded);
    length += padded.length;
    return bufferViews.length - 1;
  };
  const vec3 = (values: number[], bounds = false) => {
    const data = Float32Array.from(values);
    const accessor: Record<string, unknown> = {
      bufferView: view(data),
      componentType: 5126,
      count: data.length / 3,
      type: 'VEC3',
    };
    if (bounds) {
      const min = [0, 1, 2].map((k) => Math.min(...values.filter((_, i) => i % 3 === k)));
      const max = [0, 1, 2].map((k) => Math.max(...values.filter((_, i) => i % 3 === k)));
      Object.assign(accessor, { min, max });
    }
    return accessors.push(accessor) - 1;
  };
  const meshes: Record<string, unknown>[] = [];
  const mesh = (parts: Primitive[]) => {
    const primitives = parts.map((p) => ({
      attributes: { POSITION: vec3(p.positions, true), NORMAL: vec3(p.normals) },
      indices:
        accessors.push({
          bufferView: view(Uint16Array.from(p.indices)),
          componentType: 5123,
          count: p.indices.length,
          type: 'SCALAR',
        }) - 1,
      material: p.material,
      ...(p.target ? { targets: [{ POSITION: vec3(p.target, true) }] } : {}),
    }));
    return meshes.push({ primitives, ...(parts.some((p) => p.target) ? { weights: [0] } : {}) }) - 1;
  };

  const SKIN = 0;
  const SHIRT = 1;
  const DARK = 3;
  const nodes: Record<string, unknown>[] = [];
  const node = (name: string, translation: Vec3, extra: Record<string, unknown> = {}) =>
    nodes.push({ name, translation, ...extra }) - 1;
  const parent = (of: number, children: number[]) => {
    (nodes[of] as { children?: number[] }).children = children;
  };

  // The skeleton, in metres, facing +Z with the arms out (the VRM 1.0 rest pose); the face sets the arms down.
  const root = node('root', [0, 0, 0]);
  const hips = node('hips', [0, 0.95, 0]);
  const spine = node('spine', [0, 0.1, 0]);
  const chest = node('chest', [0, 0.15, 0]);
  const neck = node('neck', [0, 0.2, 0]);
  const head = node('head', [0, 0.08, 0]);
  const torso = node('torso', [0, 0, 0], { mesh: mesh([box([0, 0.05, 0], [0.34, 0.42, 0.19], SHIRT)]) });
  const neckMesh = node('neck-mesh', [0, 0, 0], { mesh: mesh([box([0, 0.04, 0], [0.07, 0.1, 0.07], SKIN)]) });
  const face = node('face', [0, 0, 0], {
    mesh: mesh([
      box([0, 0.1, 0], [0.16, 0.21, 0.17], SKIN),
      box([-0.035, 0.125, 0.087], [0.025, 0.02, 0.004], DARK),
      box([0.035, 0.125, 0.087], [0.025, 0.02, 0.004], DARK),
    ]),
  });
  const mouthNode = node('mouth', [0, 0, 0], { mesh: mesh([mouth([0, 0.06, 0.0875], 0.055, 0.035)]) });
  parent(root, [hips]);
  parent(head, [face, mouthNode]);
  parent(neck, [neckMesh, head]);

  const arm = (side: 1 | -1) => {
    const name = side === 1 ? 'left' : 'right';
    const upper = node(`${name}UpperArm`, [side * 0.19, 0.17, 0]);
    const lower = node(`${name}LowerArm`, [side * 0.26, 0, 0]);
    const hand = node(`${name}Hand`, [side * 0.24, 0, 0]);
    const upperMesh = node(`${name}-upper`, [0, 0, 0], {
      mesh: mesh([box([side * 0.13, 0, 0], [0.26, 0.075, 0.075], SHIRT)]),
    });
    const lowerMesh = node(`${name}-lower`, [0, 0, 0], {
      mesh: mesh([box([side * 0.12, 0, 0], [0.24, 0.065, 0.065], SKIN)]),
    });
    parent(upper, [upperMesh, lower]);
    parent(lower, [lowerMesh, hand]);
    return { upper, lower, hand };
  };
  const leg = (side: 1 | -1) => {
    const name = side === 1 ? 'left' : 'right';
    const upper = node(`${name}UpperLeg`, [side * 0.09, -0.05, 0]);
    const lower = node(`${name}LowerLeg`, [0, -0.42, 0]);
    const foot = node(`${name}Foot`, [0, -0.42, 0]);
    parent(upper, [lower]);
    parent(lower, [foot]);
    return { upper, lower, foot };
  };
  const left = arm(1);
  const right = arm(-1);
  const leftLeg = leg(1);
  const rightLeg = leg(-1);
  parent(chest, [torso, neck, left.upper, right.upper]);
  parent(spine, [chest]);
  parent(hips, [spine, leftLeg.upper, rightLeg.upper]);

  const binary = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    binary.set(chunk, at);
    at += chunk.length;
  }
  const material = (name: string, rgba: [number, number, number, number], unlit = false) => ({
    name,
    pbrMetallicRoughness: { baseColorFactor: rgba, metallicFactor: 0, roughnessFactor: 0.9 },
    ...(unlit ? { extensions: { KHR_materials_unlit: {} } } : {}),
    doubleSided: true,
  });
  const bone = (n: number) => ({ node: n });
  const gltf = {
    asset: { version: '2.0', generator: 'cardea live-face test' },
    extensionsUsed: ['VRMC_vrm', 'KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [root] }],
    nodes,
    meshes,
    materials: [
      material('skin', [0.85, 0.66, 0.55, 1]),
      material('shirt', [0.2, 0.32, 0.55, 1]),
      material('mouth', [1, 0, 0, 1], true),
      material('eyes', [0.08, 0.08, 0.1, 1]),
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
    extensions: {
      VRMC_vrm: {
        specVersion: '1.0',
        meta: {
          name: 'Test bust',
          authors: ['Cardea tests'],
          licenseUrl: 'https://vrm.dev/licenses/1.0/',
          avatarPermission: 'everyone',
          commercialUsage: 'corporation',
          allowRedistribution: true,
        },
        humanoid: {
          humanBones: {
            hips: bone(hips),
            spine: bone(spine),
            chest: bone(chest),
            neck: bone(neck),
            head: bone(head),
            leftUpperArm: bone(left.upper),
            leftLowerArm: bone(left.lower),
            leftHand: bone(left.hand),
            rightUpperArm: bone(right.upper),
            rightLowerArm: bone(right.lower),
            rightHand: bone(right.hand),
            leftUpperLeg: bone(leftLeg.upper),
            leftLowerLeg: bone(leftLeg.lower),
            leftFoot: bone(leftLeg.foot),
            rightUpperLeg: bone(rightLeg.upper),
            rightLowerLeg: bone(rightLeg.lower),
            rightFoot: bone(rightLeg.foot),
          },
        },
        expressions: { preset: { aa: { morphTargetBinds: [{ node: mouthNode, index: 0, weight: 1 }] } } },
      },
    },
  };
  return glbOf(gltf, binary);
}
