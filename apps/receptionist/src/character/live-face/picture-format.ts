// The numbers of a picture face (PANT-4773): one accepted portrait, cut into layers and moved as a mesh. The
// character's folder holds `picture-face/face.json` beside `character.yaml`, a binary with the meshes and their
// movements, and a few pictures. All places are in the points of the portrait the face was made from.

/** The meshes, in the order they are drawn: what is behind first. */
export const PICTURE_PARTS = [
  'body',
  'eyesL',
  'eyesR',
  'irisesL',
  'irisesR',
  'mouth',
  'lower',
  'upper',
  'hair',
] as const;
export type PicturePart = (typeof PICTURE_PARTS)[number];

/** The pictures' parts that must be there, and those a face may leave out. */
export const PICTURE_TILES = [
  'body',
  'head',
  'hair',
  'closed',
  'ah',
  'oo',
  'smile',
  'ee',
  'ff',
  'rest',
  'maskA',
  'maskB',
  'maskC',
  'eyes',
  'irises',
  'cavity',
  'tongue',
  'teeth',
] as const;
export const PICTURE_EXTRA_TILES = ['hairBack', 'lowerTeeth', 'sheen'] as const;
export type PictureTile = (typeof PICTURE_TILES)[number] | (typeof PICTURE_EXTRA_TILES)[number];

export interface PictureTilePlace {
  /** Which texture it is on, by name. */
  texture: string;
  /** What it shows: x, y, width and height in the portrait. */
  rect: [number, number, number, number];
  /** Where it lies on the texture: x, y, width and height in the texture's points. */
  at: [number, number, number, number];
}

/** One mesh: `vertices` times six floats (x, y, depth, share of the head's turn, share of the hair's swing, lip). */
export interface PictureMesh {
  vertices: number;
  at: number;
  /** Unsigned 16-bit indices, three per triangle. */
  indices: number;
  indexAt: number;
  /** Twenty 16-bit numbers per vertex, in 1/256 of a point: the ten movements, x and y each. */
  movesAt?: number;
}

/** How this portrait's head is shaped, for the shader. */
export interface PictureShape {
  /** The line the head turns about, the chin's height, how deep and how low the turning point lies. */
  axis: number;
  chin: number;
  pivot: number;
  neck: number;
  /** How far the drawing goes towards the neutral picture. */
  neutral: number;
  /** The lids' way down, so that they follow the eyeball: two weights, and whether it ends before they meet. */
  lidCurve: [number, number];
  lidGate: number;
  /** The middle of each eye and half its width. */
  eyes: [number, number, number];
  /** An extra push of one mouth corner while the lips are round: how far, where, and how wide. */
  corner: [number, number, number, number];
  /** How strongly the smile's picture comes in: fixed, and with the smile. */
  smileMask: [number, number];
  /** How far ah, oo, ee and ff lower the lip; it carries the tongue and the lower teeth. */
  lips: [number, number, number, number];
  teethShift: number;
  /** How much the eyeball darkens under a closing lid. */
  eyeShade: number;
}

/** This person's own measure of each movement. Degrees for the head, points of the portrait for the rest. */
export interface PictureMoves {
  turn: number;
  nod: number;
  roll: number;
  /** The widest smile that still looks right. */
  smile: number;
  /** The widest ah, oo, ee and ff. */
  mouth: [number, number, number, number];
  brow: number;
  gaze: [number, number];
  breath: number;
  sway: number;
}

/** What the Meet page receives: the settings, the binary as base64 and the pictures as data URIs. */
export interface PictureFacePayload {
  /** Tells it from a 3D model's payload. */
  kind: 'picture';
  /** Width and height of the portrait, and the part of it the camera shows. */
  picture: { width: number; height: number; view: [number, number, number, number] };
  textures: Record<string, { image: string; width: number; height: number }>;
  tiles: Partial<Record<PictureTile, PictureTilePlace>>;
  mesh: string;
  parts: Partial<Record<PicturePart, PictureMesh>>;
  /** The line where the closed lips meet, one row every `step` points: its height, and how far each shape opens. */
  seam: { count: number; step: number; at: number };
  shape: PictureShape;
  moves: PictureMoves;
}

/** The kit's own controls: how the face stands in one frame. Anything not named is 0. */
export interface PicturePose {
  closed: number;
  ah: number;
  oo: number;
  smile: number;
  ee: number;
  ff: number;
  mm: number;
  brow: number;
  rel: number;
  neu: number;
  turn: number;
  nod: number;
  roll: number;
  gx: number;
  gy: number;
  br: number;
  sway: number;
}
