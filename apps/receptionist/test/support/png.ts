// Small invented PNG pictures for character fixtures: a filled disc of one colour on a clear ground,
// drawn here so no art is checked in. RGBA, 8 bits a channel, no filtering.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

/** A `size`×`size` PNG with a disc of `rgb` in the middle; `mark` adds a bar across it to tell frames apart. */
export function discPng(size: number, rgb: readonly [number, number, number], mark = 0): Buffer {
  const rows: Buffer[] = [];
  const centre = (size - 1) / 2;
  const radius = size * 0.42;
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x += 1) {
      const inside = (x - centre) ** 2 + (y - centre) ** 2 <= radius ** 2;
      if (!inside) continue;
      const bar = mark > 0 && Math.abs(y - centre - mark) < size / 16;
      const at = 1 + x * 4;
      row[at] = bar ? 255 - rgb[0] : rgb[0];
      row[at + 1] = bar ? 255 - rgb[1] : rgb[1];
      row[at + 2] = bar ? 255 - rgb[2] : rgb[2];
      row[at + 3] = 255;
    }
    rows.push(row);
  }
  return rgbaPng(size, size, rows);
}

/**
 * A `size`×`size` PNG, clear but for filled boxes (fractions of the size), drawn in order: a 2D face layer
 * whose part sits in one place and whose colour names the variant (PANT-3430).
 */
export function boxPng(
  size: number,
  boxes: readonly { x0: number; y0: number; x1: number; y1: number; rgb: readonly [number, number, number] }[],
): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    for (const box of boxes) {
      if (y < box.y0 * size || y >= box.y1 * size) continue;
      for (let x = Math.round(box.x0 * size); x < Math.round(box.x1 * size); x += 1) {
        const at = 1 + x * 4;
        row[at] = box.rgb[0];
        row[at + 1] = box.rgb[1];
        row[at + 2] = box.rgb[2];
        row[at + 3] = 255;
      }
    }
    rows.push(row);
  }
  return rgbaPng(size, size, rows);
}

/** Solid rectangular background for meeting camera tests. */
export function solidPng(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + width * 4);
  row.fill(Buffer.from([...rgb, 255]), 1);
  return rgbaPng(width, height, Array(height).fill(row));
}

function rgbaPng(width: number, height: number, rows: Buffer[]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
