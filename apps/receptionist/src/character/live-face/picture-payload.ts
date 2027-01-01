// Reads a picture face (PANT-4773) from the character's folder: `picture-face/face.json` beside
// `character.yaml`, one binary and a few pictures. Everything is checked before any of it is used, and what is
// wrong is said in plain words. Nothing in it is code; the page's renderer takes numbers and pictures only.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import {
  PICTURE_EXTRA_TILES,
  PICTURE_PARTS,
  PICTURE_TILES,
  type PictureFacePayload,
  type PictureMesh,
} from './picture-format.js';

export const PICTURE_FACE_DIR = 'picture-face';
export const PICTURE_FACE_FILE = 'face.json';
export const PICTURE_FACE_FORMAT = 'cardea-picture-face';
export const PICTURE_FACE_VERSION = 1;
/** All its files together, and each side of a picture: what a page takes in at once and any graphics chip holds. */
export const PICTURE_FACE_MAX_BYTES = 16 * 1024 * 1024;
export const PICTURE_FACE_MAX_SIDE = 4096;
/** All its pictures together, unpacked: a small file can hold a very large one, and the page unpacks them all. */
export const PICTURE_FACE_MAX_PIXELS = 16_000_000;
const MAX_SETTINGS_BYTES = 64 * 1024;
const MAX_TEXTURES = 12;
/** No place, depth or share in the binary is larger than this. */
const MAX_PLACE = 100_000;

const number = z.number().finite();
const count = z.number().int().min(0).max(PICTURE_FACE_MAX_BYTES);
const side = z.number().int().min(1).max(PICTURE_FACE_MAX_SIDE);
const four = z.tuple([number, number, number, number]);
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,31}$/);
const file = z.string().min(1).max(100);
const tile = z.strictObject({
  texture: name,
  rect: four.refine((r) => r[2] > 0 && r[3] > 0, 'has no size'),
  at: z.tuple([count, count, side, side]),
});
const mesh = z.strictObject({
  vertices: z.number().int().min(3).max(65535),
  at: count,
  indices: z.number().int().min(3).max(1_000_000).multipleOf(3),
  indexAt: count,
  movesAt: count.optional(),
});
const up = z.number().min(0);

const SettingsSchema = z.strictObject({
  format: z.literal(PICTURE_FACE_FORMAT),
  version: z.literal(PICTURE_FACE_VERSION),
  picture: z.strictObject({
    width: number.positive(),
    height: number.positive(),
    view: four.refine((v) => v[2] > 0 && v[3] > 0, 'has no size'),
  }),
  textures: z
    .record(name, z.strictObject({ file, width: side, height: side }))
    .refine((t) => Object.keys(t).length <= MAX_TEXTURES, `at most ${MAX_TEXTURES} pictures`),
  tiles: z.strictObject({
    ...(Object.fromEntries(PICTURE_TILES.map((t) => [t, tile])) as Record<(typeof PICTURE_TILES)[number], typeof tile>),
    ...(Object.fromEntries(PICTURE_EXTRA_TILES.map((t) => [t, tile.optional()])) as Record<
      (typeof PICTURE_EXTRA_TILES)[number],
      z.ZodOptional<typeof tile>
    >),
  }),
  mesh: z.strictObject({
    file,
    bytes: count,
    parts: z.strictObject(
      Object.fromEntries(PICTURE_PARTS.map((p) => [p, mesh])) as Record<(typeof PICTURE_PARTS)[number], typeof mesh>,
    ),
    seam: z.strictObject({
      count: z.number().int().min(2).max(PICTURE_FACE_MAX_SIDE),
      step: number.positive(),
      at: count,
    }),
  }),
  shape: z.strictObject({
    axis: number,
    chin: number,
    pivot: number,
    neck: number,
    neutral: number.min(0).max(1),
    lidCurve: z.tuple([number, number]),
    lidGate: number.min(0).max(1),
    eyes: z.tuple([number, number, number.positive()]),
    corner: z.tuple([number, number, number, number.positive()]),
    smileMask: z.tuple([number, number]),
    lips: four,
    teethShift: number,
    eyeShade: number.min(0).max(1),
  }),
  moves: z.strictObject({
    turn: up.max(15),
    nod: up.max(15),
    roll: up.max(15),
    smile: up.max(1),
    mouth: z.tuple([up.max(1), up.max(1), up.max(1), up.max(1)]),
    brow: up.max(40),
    gaze: z.tuple([up.max(60), up.max(60)]),
    breath: up.max(40),
    sway: up.max(80),
  }),
});

export type PictureFaceRead =
  | {
      ok: true;
      payload: PictureFacePayload /** Its files, relative to the character. */;
      files: string[];
      bytes: number;
    }
  | { ok: false; reason: string };

/** Whether the character's folder brings a picture face at all, good or not. */
export function hasPictureFace(characterDir: string): boolean {
  return existsSync(join(characterDir, PICTURE_FACE_DIR));
}

class Refused extends Error {}
const refuse = (reason: string): never => {
  throw new Refused(reason);
};

/** Width and height of a WebP or PNG picture from its first bytes; undefined when it is neither. */
function pictureSize(b: Buffer): { type: 'webp' | 'png'; width: number; height: number } | undefined {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR')
    return { type: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP')
    return undefined;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return { type: 'webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ') return { type: 'webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind !== 'VP8L') return undefined;
  const bits = b.readUInt32LE(21);
  return { type: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

/** Reads and checks the picture face in `characterDir`. */
export function readPictureFace(characterDir: string): PictureFaceRead {
  try {
    const folder = join(characterDir, PICTURE_FACE_DIR);
    let left = PICTURE_FACE_MAX_BYTES;
    const files: string[] = [];
    const read = (path: string, limit: number): Buffer => {
      const shown = `${PICTURE_FACE_DIR}/${path}`;
      if (isAbsolute(path) || path.includes('\\') || path.split('/').includes('..'))
        refuse(`${JSON.stringify(path)} points outside the picture face's folder`);
      const at = join(folder, path);
      const stat = lstatSync(at, { throwIfNoEntry: false });
      if (stat === undefined) return refuse(`${shown} is missing`);
      if (stat.isSymbolicLink()) refuse(`${shown} is a link to another file; it must be the file itself`);
      if (!stat.isFile()) refuse(`${shown} is not a file`);
      // A linked folder on the way there leads outside as well.
      const inside = relative(realpathSync(characterDir), realpathSync(at));
      if (inside !== join(PICTURE_FACE_DIR, path)) refuse(`${shown} is reached through a link`);
      if (stat.size > limit)
        refuse(`${shown} is too large: ${stat.size} bytes, and ${limit} are left of what a picture face may have`);
      files.push(shown);
      return readFileSync(at);
    };

    const raw = read(PICTURE_FACE_FILE, MAX_SETTINGS_BYTES);
    left -= raw.length;
    let json: { format?: unknown; version?: unknown } | null = null;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      refuse(`${PICTURE_FACE_DIR}/${PICTURE_FACE_FILE} is not readable JSON`);
    }
    if (json?.format === PICTURE_FACE_FORMAT && json.version !== PICTURE_FACE_VERSION)
      refuse(
        `it is made for version ${String(json.version).slice(0, 20)}, and this Cardea draws version ${PICTURE_FACE_VERSION}`,
      );
    const parsed = SettingsSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return refuse(`${PICTURE_FACE_FILE} is not right at ${issue?.path.join('.') || 'the top'}: ${issue?.message}`);
    }
    const s = parsed.data;

    const bin = read(s.mesh.file, left);
    left -= bin.length;
    if (bin.length !== s.mesh.bytes)
      refuse(`${s.mesh.file} has ${bin.length} bytes and should have ${s.mesh.bytes}; it was not copied whole`);
    const holds = (what: string, at: number, bytes: number, align: number) => {
      if (at % align !== 0 || at + bytes > bin.length) refuse(`${what} does not fit in ${s.mesh.file}`);
    };
    /** A place must be a number near the portrait; one that is none, or lies far away, tears the face apart. */
    const sound = (what: string, at: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const value = bin.readFloatLE(at + i * 4);
        if (!Number.isFinite(value)) refuse(`${what} has a value in ${s.mesh.file} that is not a number`);
        if (Math.abs(value) > MAX_PLACE)
          refuse(`${what} has a value in ${s.mesh.file} that is far outside the picture`);
      }
    };
    for (const [part, m] of Object.entries(s.mesh.parts) as [string, PictureMesh][]) {
      holds(part, m.at, m.vertices * 24, 4);
      sound(part, m.at, m.vertices * 6);
      holds(part, m.indexAt, m.indices * 2, 2);
      if (m.movesAt !== undefined) holds(part, m.movesAt, m.vertices * 40, 2);
      for (let i = 0; i < m.indices; i++)
        if (bin.readUInt16LE(m.indexAt + i * 2) >= m.vertices) refuse(`${part} names a point it does not have`);
    }
    holds('the line of the lips', s.mesh.seam.at, s.mesh.seam.count * 20, 4);
    sound('the line of the lips', s.mesh.seam.at, s.mesh.seam.count * 5);

    const textures: PictureFacePayload['textures'] = {};
    let pixels = 0;
    for (const [key, texture] of Object.entries(s.textures)) {
      const bytes = read(texture.file, left);
      left -= bytes.length;
      const size = pictureSize(bytes);
      if (size === undefined) return refuse(`${texture.file} is not a WebP or PNG picture`);
      if (size.width !== texture.width || size.height !== texture.height)
        refuse(`${texture.file} is ${size.width}x${size.height} and should be ${texture.width}x${texture.height}`);
      pixels += size.width * size.height;
      if (pixels > PICTURE_FACE_MAX_PIXELS)
        refuse(
          `its pictures are too large together: at most ${PICTURE_FACE_MAX_PIXELS / 1_000_000} million points, and ${texture.file} goes over that`,
        );
      textures[key] = {
        image: `data:image/${size.type};base64,${bytes.toString('base64')}`,
        width: size.width,
        height: size.height,
      };
    }
    for (const [key, place] of Object.entries(s.tiles)) {
      if (!place) continue;
      const on = Object.hasOwn(textures, place.texture) ? textures[place.texture] : undefined;
      if (!on) return refuse(`${key} is on a picture that is not there: ${place.texture}`);
      if (place.at[0] + place.at[2] > on.width || place.at[1] + place.at[3] > on.height)
        refuse(`${key} lies outside its picture`);
    }
    return {
      ok: true,
      payload: {
        kind: 'picture',
        picture: s.picture,
        textures,
        tiles: s.tiles as PictureFacePayload['tiles'],
        mesh: bin.toString('base64'),
        parts: s.mesh.parts as PictureFacePayload['parts'],
        seam: s.mesh.seam,
        shape: s.shape,
        moves: s.moves,
      },
      files,
      bytes: PICTURE_FACE_MAX_BYTES - left,
    };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.message };
    return { ok: false, reason: `the files in ${PICTURE_FACE_DIR} cannot be read` };
  }
}
