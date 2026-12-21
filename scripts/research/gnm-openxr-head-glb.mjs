#!/usr/bin/env node
// PANT-3170. Converts Google's GNM-v4 OpenXR head (`gnm_openxr_head.npz`, Apache 2.0, from
// huggingface.co/google/gnm-v4) into a GLB the live face can draw: the neutral template mesh split into its
// parts (skin, eyes, teeth, tongue), with the 68 OpenXR expressions as named, sparse morph targets.
//
// It is the stand-in test model until a character maker supplies Ember's own (D66): the GLB marks itself as
// a test model, and the Meet camera says so on screen. Cardea makes no art, so nothing here is textured.
//
//   node scripts/research/gnm-openxr-head-glb.mjs <gnm_openxr_head.npz> <out.glb>
//
// No dependencies: the .npz is a zip of .npy arrays, read with node:zlib. Only plain little-endian arrays
// are read; anything else (pickled objects, big-endian, Fortran order) is refused.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const GNM_TEST_MODEL_NOTICE = 'Test model: GNM OpenXR head (Apache 2.0), not the character';

/** Flat colours for each part, linear RGB: a clay head, light eyes and teeth, a pink tongue. */
const PART_COLOURS = {
  skin: [0.55, 0.42, 0.36, 1],
  left_eye: [0.82, 0.82, 0.8, 1],
  right_eye: [0.82, 0.82, 0.8, 1],
  upper_teeth_and_gums: [0.78, 0.72, 0.66, 1],
  lower_teeth_and_gums: [0.78, 0.72, 0.66, 1],
  tongue: [0.6, 0.25, 0.25, 1],
};

/** Reads every entry of a zip file (stored or deflated) by name. */
export function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip file');
  let count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  // Zip64: the end record points at a larger record that holds the real count and offset.
  if (offset === 0xffffffff || count === 0xffff) {
    const locator = end - 20;
    if (locator < 0 || view.getUint32(locator, true) !== 0x07064b50) throw new Error('a broken zip64 file');
    const record = Number(view.getBigUint64(locator + 8, true));
    count = Number(view.getBigUint64(record + 32, true));
    offset = Number(view.getBigUint64(record + 48, true));
  }
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('a broken zip directory');
    const method = view.getUint16(offset + 10, true);
    let compressed = view.getUint32(offset + 20, true);
    let size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    let local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    // Zip64 sizes and offset, in the order the fields that overflowed appear.
    let extra = offset + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra + 4 <= extraEnd) {
      const id = view.getUint16(extra, true);
      const length = view.getUint16(extra + 2, true);
      if (id === 0x0001) {
        let at = extra + 4;
        if (size === 0xffffffff) {
          size = Number(view.getBigUint64(at, true));
          at += 8;
        }
        if (compressed === 0xffffffff) {
          compressed = Number(view.getBigUint64(at, true));
          at += 8;
        }
        if (local === 0xffffffff) local = Number(view.getBigUint64(at, true));
      }
      extra += 4 + length;
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    if (method === 0) entries.set(name, data);
    else if (method === 8) entries.set(name, new Uint8Array(inflateRawSync(data)));
    else throw new Error(`${name}: unsupported zip method ${method}`);
    if (entries.get(name).length !== size) throw new Error(`${name}: wrong size after unpacking`);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Reads one .npy array: its dtype, shape and data as a typed array (or strings for unicode arrays). */
export function readNpy(bytes) {
  const magic = new TextDecoder().decode(bytes.subarray(1, 6));
  if (bytes[0] !== 0x93 || magic !== 'NUMPY') throw new Error('not a .npy array');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = bytes[6];
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerStart = major === 1 ? 10 : 12;
  const header = new TextDecoder().decode(bytes.subarray(headerStart, headerStart + headerLength));
  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1];
  const fortran = /'fortran_order':\s*(True|False)/.exec(header)?.[1];
  const shapeText = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1];
  if (!descr || !fortran || shapeText === undefined) throw new Error('a .npy header without descr, order or shape');
  if (fortran === 'True') throw new Error('Fortran-ordered arrays are not read');
  const shape = shapeText
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number);
  const length = shape.reduce((a, b) => a * b, 1);
  const body = bytes.slice(headerStart + headerLength);
  if (descr === '<f4') return { shape, data: new Float32Array(body.buffer, 0, length) };
  if (descr === '<i4') return { shape, data: new Int32Array(body.buffer, 0, length) };
  const unicode = /^<U(\d+)$/.exec(descr);
  if (unicode) {
    const width = Number(unicode[1]) * 4;
    const strings = [];
    for (let i = 0; i < length; i++) {
      const chars = new Uint32Array(body.buffer, i * width, width / 4);
      strings.push(String.fromCodePoint(...chars.filter((c) => c !== 0)));
    }
    return { shape, data: strings };
  }
  throw new Error(`unsupported .npy dtype ${descr}`);
}

/** Smooth vertex normals from the triangles, so the head shades without seams inside each part. */
function vertexNormals(positions, triangles) {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t] * 3, triangles[t + 1] * 3, triangles[t + 2] * 3];
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v + k] += n[k];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let k = 0; k < 3; k++) normals[i + k] /= length;
  }
  return normals;
}

/** Builds the GLB from the arrays of `gnm_openxr_head.npz`. */
export function gnmHeadGlb(npz) {
  const need = (name) => {
    const entry = npz.get(`${name}.npy`);
    if (!entry) throw new Error(`the archive has no ${name}`);
    return readNpy(entry);
  };
  const template = need('template_vertex_positions');
  const vertexCount = template.shape[0];
  const triangles = need('triangles');
  const expressions = need('expression_basis');
  const names = need('expression_names').data;
  const groupNames = need('vertex_group_names').data;
  const groups = need('vertex_groups');
  const parts = need('mesh_component_names').data;
  const variant = npz.has('variant.npy') ? readNpy(npz.get('variant.npy')).data[0] : 'unknown';
  const version = npz.has('version.npy') ? readNpy(npz.get('version.npy')).data[0] : 'unknown';
  if (template.shape[1] !== 3 || triangles.shape[1] !== 3) throw new Error('unexpected mesh shapes');
  if (expressions.shape[0] !== names.length || expressions.shape[1] !== vertexCount) {
    throw new Error('the expression basis does not match the mesh');
  }

  // Each vertex belongs to the part whose vertex group weighs most on it; each triangle to its first vertex's.
  const partOf = new Int32Array(vertexCount).fill(0);
  const best = new Float32Array(vertexCount).fill(-1);
  parts.forEach((part, p) => {
    const g = groupNames.indexOf(part);
    if (g < 0) return;
    for (let v = 0; v < vertexCount; v++) {
      const w = groups.data[g * vertexCount + v];
      if (w > best[v]) {
        best[v] = w;
        partOf[v] = p;
      }
    }
  });

  const chunks = [];
  let byteLength = 0;
  const bufferViews = [];
  const accessors = [];
  const addView = (array) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    chunks.push(bytes);
    byteLength += bytes.length;
    const pad = (4 - (bytes.length % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      byteLength += pad;
    }
    return bufferViews.length - 1;
  };
  const addAccessor = (accessor) => accessors.push(accessor) - 1;
  const vec3Bounds = (array) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < array.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], array[i + k]);
        max[k] = Math.max(max[k], array[i + k]);
      }
    }
    return { min, max };
  };

  const materials = [];
  const primitives = [];
  parts.forEach((part, p) => {
    const tris = [];
    for (let t = 0; t < triangles.data.length; t += 3) if (partOf[triangles.data[t]] === p) tris.push(t);
    if (tris.length === 0) return;
    const local = new Map();
    const indices = new Uint32Array(tris.length * 3);
    tris.forEach((t, i) => {
      for (let k = 0; k < 3; k++) {
        const v = triangles.data[t + k];
        if (!local.has(v)) local.set(v, local.size);
        indices[i * 3 + k] = local.get(v);
      }
    });
    const globals = [...local.keys()];
    const positions = new Float32Array(globals.length * 3);
    globals.forEach((v, i) => {
      positions.set(template.data.subarray(v * 3, v * 3 + 3), i * 3);
    });
    const position = addAccessor({
      bufferView: addView(positions),
      componentType: 5126,
      count: globals.length,
      type: 'VEC3',
      ...vec3Bounds(positions),
    });
    const normal = addAccessor({
      bufferView: addView(vertexNormals(positions, indices)),
      componentType: 5126,
      count: globals.length,
      type: 'VEC3',
    });
    const index = addAccessor({
      bufferView: addView(indices),
      componentType: 5125,
      count: indices.length,
      type: 'SCALAR',
    });
    // Sparse morph targets: only the vertices an expression moves are stored.
    const targets = names.map((_, e) => {
      const moved = [];
      const deltas = [];
      globals.forEach((v, i) => {
        const at = (e * vertexCount + v) * 3;
        const d = expressions.data.subarray(at, at + 3);
        if (Math.abs(d[0]) > 1e-7 || Math.abs(d[1]) > 1e-7 || Math.abs(d[2]) > 1e-7) {
          moved.push(i);
          deltas.push(d[0], d[1], d[2]);
        }
      });
      const accessor = { componentType: 5126, count: globals.length, type: 'VEC3' };
      if (moved.length > 0) {
        const values = Float32Array.from(deltas);
        Object.assign(accessor, vec3Bounds(values), {
          sparse: {
            count: moved.length,
            indices: { bufferView: addView(Uint32Array.from(moved)), componentType: 5125 },
            values: { bufferView: addView(values) },
          },
        });
      } else {
        Object.assign(accessor, { min: [0, 0, 0], max: [0, 0, 0] });
      }
      return { POSITION: addAccessor(accessor) };
    });
    materials.push({
      name: part,
      pbrMetallicRoughness: { baseColorFactor: PART_COLOURS[part] ?? [0.6, 0.6, 0.6, 1], metallicFactor: 0 },
    });
    primitives.push({
      attributes: { POSITION: position, NORMAL: normal },
      indices: index,
      material: materials.length - 1,
      targets,
      extras: { targetNames: names },
    });
  });

  const gltf = {
    asset: {
      version: '2.0',
      generator: 'cardea scripts/research/gnm-openxr-head-glb.mjs (PANT-3170)',
      copyright: `GNM ${variant} ${version}, Copyright Google LLC, Apache License 2.0`,
      extras: { cardea_test_model: GNM_TEST_MODEL_NOTICE },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'gnm_openxr_head', mesh: 0 }],
    meshes: [{ name: 'gnm_openxr_head', primitives, weights: names.map(() => 0), extras: { targetNames: names } }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  return glb(gltf, chunks, byteLength);
}

function glb(gltf, chunks, binLength) {
  let json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (json.length % 4)) % 4;
  if (jsonPad) json = Uint8Array.from([...json, ...new Array(jsonPad).fill(0x20)]);
  const total = 12 + 8 + json.length + 8 + binLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  let at = 20 + json.length;
  view.setUint32(at, binLength, true);
  view.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: node scripts/research/gnm-openxr-head-glb.mjs <gnm_openxr_head.npz> <out.glb>');
    process.exit(2);
  }
  const out = gnmHeadGlb(readZip(readFileSync(input)));
  writeFileSync(output, out);
  console.log(`wrote ${output}: ${(out.length / 1e6).toFixed(1)} MB`);
}
