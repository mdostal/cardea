// Makes a model file safe and simple for the browser to open (PANT-3421). A .glb or .vrm goes through as it is. A
// .gltf with its data inside is packed into one binary file, because the app's content rules let the page fetch
// nothing but its own address, `data:` included. A model that names any other file is refused.
const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

interface GltfJson {
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number }[];
  images?: { uri?: string }[];
}

const pad4 = (n: number) => (n + 3) & ~3;
const isData = (uri: string | undefined) => uri === undefined || uri.startsWith('data:');

function decodeDataUri(uri: string): Uint8Array {
  const match = /^data:[^,]*;base64,(.*)$/s.exec(uri);
  if (!match?.[1]) throw new Error('The model has data the app cannot read.');
  return Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0));
}

function refuseOutsideFiles(json: GltfJson): void {
  for (const part of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (!isData(part.uri)) throw new Error('The model names a file outside itself.');
  }
}

/** The model as one binary glTF file with nothing outside it. */
export function selfContainedGlb(bytes: ArrayBuffer): ArrayBuffer {
  const view = new DataView(bytes);
  if (bytes.byteLength >= 20 && view.getUint32(0, true) === GLB_MAGIC) {
    const text = new TextDecoder().decode(new Uint8Array(bytes, 20, view.getUint32(12, true)));
    refuseOutsideFiles(JSON.parse(text) as GltfJson);
    return bytes;
  }
  const json = JSON.parse(new TextDecoder().decode(bytes)) as GltfJson;
  refuseOutsideFiles(json);
  const parts = (json.buffers ?? []).map((buffer) => decodeDataUri(buffer.uri ?? ''));
  const starts: number[] = [];
  let size = 0;
  for (const part of parts) {
    starts.push(size);
    size += pad4(part.byteLength);
  }
  for (const bufferView of json.bufferViews ?? []) {
    bufferView.byteOffset = (bufferView.byteOffset ?? 0) + (starts[bufferView.buffer] ?? 0);
    bufferView.buffer = 0;
  }
  json.buffers = size > 0 ? [{ byteLength: size }] : [];
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonSize = pad4(text.byteLength);
  const total = 12 + 8 + jsonSize + (size > 0 ? 8 + size : 0);
  const out = new Uint8Array(total);
  const head = new DataView(out.buffer);
  head.setUint32(0, GLB_MAGIC, true);
  head.setUint32(4, 2, true);
  head.setUint32(8, total, true);
  head.setUint32(12, jsonSize, true);
  head.setUint32(16, JSON_CHUNK, true);
  out.fill(0x20, 20, 20 + jsonSize);
  out.set(text, 20);
  if (size > 0) {
    const at = 20 + jsonSize;
    head.setUint32(at, size, true);
    head.setUint32(at + 4, BIN_CHUNK, true);
    parts.forEach((part, i) => {
      out.set(part, at + 8 + (starts[i] ?? 0));
    });
  }
  return out.buffer;
}
