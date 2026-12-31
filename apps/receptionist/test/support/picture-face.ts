// A small DRAWN picture face for the tests (PANT-4773): coloured boxes on the grid of a 2752x1536 portrait. It
// is made here, so that no person's picture is ever checked in. The head is one box with two holes for the eyes;
// its lower half comes down as it speaks and shows the dark mouth behind it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PictureMoves, PicturePart, PictureTilePlace } from '../../src/character/live-face/picture-format.js';
import { boxPng } from './png.js';

type Rgb = readonly [number, number, number];
type Rect = [number, number, number, number];
const SKIN: Rgb = [220, 180, 150];
const HEAD: Rect = [1080, 300, 600, 640];
const LIPS = 800;

/** Cells of 32 points on a 256-point sheet, each one colour. */
const CELLS: [string, Rect, Rgb][] = [
  ['body', [900, 900, 960, 636], [40, 90, 160]],
  ['hair', [1060, 240, 640, 130], [150, 60, 30]],
  ['closed', HEAD, [120, 80, 60]],
  ['ah', HEAD, SKIN],
  ['oo', HEAD, SKIN],
  ['smile', HEAD, [250, 200, 170]],
  ['ee', HEAD, SKIN],
  ['ff', HEAD, SKIN],
  ['rest', HEAD, SKIN],
  ['maskA', HEAD, [255, 255, 255]],
  ['maskB', HEAD, [255, 255, 255]],
  ['maskC', HEAD, [255, 255, 0]],
  ['eyes', [1150, 440, 460, 120], [255, 255, 255]],
  ['irises', [1150, 440, 460, 120], [20, 60, 20]],
  ['cavity', [1230, 760, 300, 180], [50, 0, 10]],
  ['tongue', [1300, 860, 160, 60], [180, 60, 70]],
  ['teeth', [1300, 770, 160, 30], [240, 240, 230]],
];

export interface DrawnFace {
  settings: Record<string, unknown> & {
    version: number;
    textures: Record<string, { file: string; width: number; height: number }>;
    tiles: Record<string, PictureTilePlace>;
    mesh: {
      file: string;
      bytes: number;
      parts: Record<string, Record<string, number>>;
      seam: { count: number; step: number; at: number };
    };
    moves: PictureMoves;
  };
  files: Map<string, Buffer>;
}

export function drawnFace(): DrawnFace {
  const tiles: Record<string, PictureTilePlace> = {
    head: { texture: 'head', rect: HEAD, at: [0, 0, 128, 128] },
  };
  const boxes = CELLS.map(([name, rect, rgb], i) => {
    const x = (i % 8) * 32;
    const y = Math.floor(i / 8) * 32;
    tiles[name] = { texture: 'sheet', rect, at: [x, y, 32, 32] };
    return { x0: x / 256, y0: y / 256, x1: (x + 32) / 256, y1: (y + 32) / 256, rgb };
  });
  const files = new Map([
    ['sheet.png', boxPng(256, boxes)],
    [
      'head.png',
      boxPng(128, [
        { x0: 0, y0: 0, x1: 1, y1: 0.25, rgb: SKIN },
        { x0: 0, y0: 0.38, x1: 1, y1: 1, rgb: SKIN },
        { x0: 0, y0: 0.25, x1: 0.18, y1: 0.38, rgb: SKIN },
        { x0: 0.38, y0: 0.25, x1: 0.62, y1: 0.38, rgb: SKIN },
        { x0: 0.82, y0: 0.25, x1: 1, y1: 0.38, rgb: SKIN },
      ]),
    ],
  ]);

  const chunks: Buffer[] = [];
  let at = 0;
  const add = (data: Buffer) => {
    const start = at;
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    chunks.push(padded);
    at += padded.length;
    return start;
  };
  const parts: Record<string, Record<string, number>> = {};
  /** One box of two triangles; `turns` is its share of the head's turn, `down` how far the open mouth lowers it. */
  const box = (name: PicturePart, [x, y, w, h]: Rect, turns: number, down?: number) => {
    const points = [x, y, x + w, y, x, y + h, x + w, y + h];
    const rows = Buffer.alloc(4 * 24);
    const moves = Buffer.alloc(4 * 40);
    for (let i = 0; i < 4; i++) {
      [points[i * 2] ?? 0, points[i * 2 + 1] ?? 0, 0, turns, name === 'hair' ? 1 : 0, 0].forEach((v, k) => {
        rows.writeFloatLE(v, i * 24 + k * 4);
      });
      // Of the ten movements, x and y each: how far "ah", "oo", "ee" and "ff" bring it down.
      for (const shape of [1, 2, 4, 5]) moves.writeInt16LE((down ?? 0) * 256, i * 40 + shape * 4 + 2);
    }
    const indices = Buffer.alloc(12);
    [0, 2, 1, 1, 2, 3].forEach((v, i) => {
      indices.writeUInt16LE(v, i * 2);
    });
    parts[name] = {
      vertices: 4,
      at: add(rows),
      indices: 6,
      indexAt: add(indices),
      ...(down === undefined ? {} : { movesAt: add(moves) }),
    };
  };
  box('body', [900, 900, 960, 636], 0);
  box('eyesL', [1170, 450, 160, 100], 1);
  box('eyesR', [1430, 450, 160, 100], 1);
  box('irisesL', [1220, 460, 50, 80], 1);
  box('irisesR', [1480, 460, 50, 80], 1);
  box('mouth', [1230, 770, 300, 160], 1);
  box('lower', [1080, LIPS - 10, 600, 150], 1, 90);
  box('upper', [1080, 300, 600, LIPS + 10 - 300], 1, 0);
  box('hair', [1060, 240, 640, 130], 1);
  const seam = Buffer.alloc(1376 * 20);
  for (let i = 0; i < 1376 * 5; i++) seam.writeFloatLE(i % 5 === 0 ? LIPS : 90, i * 4);
  const seamAt = add(seam);
  files.set('mesh.bin', Buffer.concat(chunks));

  return {
    files,
    settings: {
      format: 'cardea-picture-face',
      version: 1,
      picture: { width: 2752, height: 1536, view: [176, 0, 2400, 1350] },
      textures: {
        sheet: { file: 'sheet.png', width: 256, height: 256 },
        head: { file: 'head.png', width: 128, height: 128 },
      },
      tiles,
      mesh: { file: 'mesh.bin', bytes: at, parts, seam: { count: 1376, step: 2, at: seamAt } },
      shape: {
        axis: 1380,
        chin: 925,
        pivot: 118,
        neck: 85,
        neutral: 0.8,
        lidCurve: [0, 1],
        lidGate: 0,
        eyes: [1250, 1510, 80],
        corner: [0, 0, 0, 1],
        smileMask: [1.2, 0],
        lips: [90, 90, 90, 90],
        teethShift: 5,
        eyeShade: 0,
      },
      moves: {
        turn: 5,
        nod: 3,
        roll: 2,
        smile: 0.4,
        mouth: [0.6, 0.85, 0.85, 0.8],
        brow: 2,
        gaze: [20, 6],
        breath: 3,
        sway: 14,
      },
    },
  };
}

/** Writes the drawn face, or a changed one, as `picture-face/` in a character's folder. */
export function writeDrawnFace(characterDir: string, change?: (face: DrawnFace) => void): void {
  const face = drawnFace();
  change?.(face);
  const dir = join(characterDir, 'picture-face');
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of face.files) writeFileSync(join(dir, name), bytes);
  writeFileSync(join(dir, 'face.json'), JSON.stringify(face.settings));
}
