// A character's 3D model as the operator UI receives it (PANT-3421): one self-contained GLB, checked here
// before a byte leaves the listener. The file is untrusted data (D66: Cardea makes no art, a character maker
// supplied it), so nothing in it is ever fetched: a GLB or VRM that names an outside file or address is
// refused, and a glTF JSON file has its embedded `data:` buffers and images packed into one binary chunk.
// glTF has no scripts; the browser's loader is also told to load no address at all.
import { CHARACTER_MODEL_MAX_BYTES } from './format.js';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

export type ModelFileResult = { ok: true; glb: Buffer } | { ok: false; reason: string };

interface GltfJson {
  asset?: { version?: unknown };
  buffers?: { byteLength?: unknown; uri?: unknown }[];
  bufferViews?: { buffer?: unknown; byteOffset?: unknown; byteLength?: unknown }[];
  images?: { uri?: unknown; bufferView?: unknown; mimeType?: unknown }[];
}

const IMAGE_MIME = /^image\/(png|jpeg|webp|ktx2)$/;
const pad4 = (n: number) => (n + 3) & ~3;

/** Reads a GLB container: its JSON and its binary chunk. */
function readGlb(bytes: Buffer): { json: GltfJson; bin: Buffer | undefined } | string {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== GLB_MAGIC) return 'not a GLB file';
  if (bytes.readUInt32LE(4) !== 2) return 'not glTF 2.0';
  const total = bytes.readUInt32LE(8);
  if (total > bytes.length) return 'the file is cut short';
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== CHUNK_JSON || 20 + jsonLength > total) return 'the JSON chunk is missing';
  let json: GltfJson;
  try {
    json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')) as GltfJson;
  } catch {
    return 'the JSON chunk cannot be read';
  }
  let bin: Buffer | undefined;
  const at = 20 + pad4(jsonLength);
  if (at + 8 <= total && bytes.readUInt32LE(at + 4) === CHUNK_BIN) {
    const length = bytes.readUInt32LE(at);
    if (at + 8 + length > total) return 'the binary chunk is cut short';
    bin = bytes.subarray(at + 8, at + 8 + length);
  }
  return { json, bin };
}

/** Writes a GLB from its JSON and binary chunk. */
function writeGlb(json: GltfJson, bin: Buffer | undefined): Buffer {
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonChunk = Buffer.alloc(pad4(text.length), 0x20);
  text.copy(jsonChunk);
  const binChunk = bin ? Buffer.alloc(pad4(bin.length)) : undefined;
  if (bin && binChunk) bin.copy(binChunk);
  const total = 12 + 8 + jsonChunk.length + (binChunk ? 8 + binChunk.length : 0);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(GLB_MAGIC, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  head.writeUInt32LE(jsonChunk.length, 12);
  head.writeUInt32LE(CHUNK_JSON, 16);
  const parts = [head, jsonChunk];
  if (binChunk) {
    const binHead = Buffer.alloc(8);
    binHead.writeUInt32LE(binChunk.length, 0);
    binHead.writeUInt32LE(CHUNK_BIN, 4);
    parts.push(binHead, binChunk);
  }
  return Buffer.concat(parts);
}

/** The bytes of a base64 `data:` address; undefined for anything else, which is never fetched. */
function dataBytes(uri: string): { bytes: Buffer; mime: string } | undefined {
  const match = /^data:([a-z0-9.+/-]*)(;base64)?,(.*)$/is.exec(uri);
  if (!match?.[2]) return undefined;
  return { bytes: Buffer.from(match[3] ?? '', 'base64'), mime: (match[1] ?? '').toLowerCase() };
}

/** True when the model names no file or address outside itself. */
function selfContained(json: GltfJson): boolean {
  return (
    (json.buffers ?? []).every((b) => b.uri === undefined) && (json.images ?? []).every((i) => i.uri === undefined)
  );
}

/** Packs a glTF JSON file whose buffers and images are all `data:` addresses into one GLB. */
function packGltf(json: GltfJson): ModelFileResult {
  const buffers = json.buffers ?? [];
  if (buffers.length === 0) return { ok: false, reason: 'the model has no data' };
  const chunks: Buffer[] = [];
  const starts: number[] = [];
  let size = 0;
  for (const buffer of buffers) {
    const data = typeof buffer.uri === 'string' ? dataBytes(buffer.uri) : undefined;
    if (!data) return { ok: false, reason: 'the model names a file or address outside itself' };
    starts.push(size);
    const padded = Buffer.alloc(pad4(data.bytes.length));
    data.bytes.copy(padded);
    chunks.push(padded);
    size += padded.length;
  }
  const views = (json.bufferViews ?? []).map((view) => {
    const index = typeof view.buffer === 'number' ? view.buffer : -1;
    const start = starts[index];
    if (start === undefined) return undefined;
    const offset = typeof view.byteOffset === 'number' ? view.byteOffset : 0;
    return { ...view, buffer: 0, byteOffset: start + offset };
  });
  if (views.some((view) => view === undefined)) return { ok: false, reason: 'a buffer view names no buffer' };
  const images = [];
  const bufferViews = views as NonNullable<(typeof views)[number]>[];
  for (const image of json.images ?? []) {
    if (image.uri === undefined) {
      images.push(image);
      continue;
    }
    const data = typeof image.uri === 'string' ? dataBytes(image.uri) : undefined;
    if (!data || !IMAGE_MIME.test(data.mime))
      return { ok: false, reason: 'the model names a file or address outside itself' };
    const padded = Buffer.alloc(pad4(data.bytes.length));
    data.bytes.copy(padded);
    bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.bytes.length });
    chunks.push(padded);
    size += padded.length;
    const { uri: _uri, ...rest } = image;
    images.push({ ...rest, bufferView: bufferViews.length - 1, mimeType: data.mime });
  }
  const bin = Buffer.concat(chunks);
  const packed: GltfJson = {
    ...json,
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    ...(json.images ? { images } : {}),
  };
  return { ok: true, glb: writeGlb(packed, bin) };
}

/**
 * The model as one self-contained GLB, or why it cannot be served: over the size limit of
 * `docs/character-format.md`, not glTF 2.0, or naming a file or address outside itself.
 */
export function modelForBrowser(bytes: Buffer): ModelFileResult {
  if (bytes.length > CHARACTER_MODEL_MAX_BYTES) return { ok: false, reason: 'the model is over 50 MiB' };
  if (bytes.length >= 4 && bytes.readUInt32LE(0) === GLB_MAGIC) {
    const read = readGlb(bytes);
    if (typeof read === 'string') return { ok: false, reason: read };
    if (!selfContained(read.json)) return { ok: false, reason: 'the model names a file or address outside itself' };
    return { ok: true, glb: bytes };
  }
  let json: GltfJson;
  try {
    json = JSON.parse(bytes.toString('utf8')) as GltfJson;
  } catch {
    return { ok: false, reason: 'not a glTF file' };
  }
  if (typeof json !== 'object' || json === null || json.asset?.version !== '2.0')
    return { ok: false, reason: 'not glTF 2.0' };
  const packed = packGltf(json);
  if (packed.ok && packed.glb.length > CHARACTER_MODEL_MAX_BYTES)
    return { ok: false, reason: 'the model is over 50 MiB' };
  return packed;
}
