// @vitest-environment node
// UI.86: the exports listed in the logo README, made by scripts/icons.mjs from the two mark files.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateIcons, LOGO_DIR, PAPER, PUBLIC_DIR, readMark, TEAL } from '../../scripts/icons.mjs';

/** The README's geometry, which the brand guide fixes; an export may never change it. */
const ARCH = 'd="M11 57V30a21 21 0 0 1 42 0V57" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"';
const BARS = [
  'x="19" y="34" width="6" height="12" rx="3"',
  'x="29" y="24" width="6" height="32" rx="3"',
  'x="39" y="30" width="6" height="20" rx="3"',
];

interface Export {
  file: string;
  /** Pixel sizes; empty for the vector favicon. */
  sizes: number[];
}

/** The rows of the README's "Required exports" table, one entry per file. */
function readmeExports(): Export[] {
  const readme = readFileSync(join(LOGO_DIR, 'README.md'), 'utf8');
  const section = readme.split('## Required exports')[1] ?? '';
  const rows = section.split('\n').filter((line) => /^\|\s*`/.test(line));
  return rows.flatMap((row) => {
    const [names = '', size = ''] = row.split('|').slice(1, 3);
    const files = [...names.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string);
    const numbers = [...size.matchAll(/\d+/g)].map((match) => Number(match[0]));
    if (files.length === 1) return [{ file: files[0] as string, sizes: [...new Set(numbers)] }];
    // `icon-192.png`, `icon-512.png` | 192, 512: one size per file, in order.
    return files.map((file, index) => ({ file, sizes: [numbers[index] as number] }));
  });
}

function pngSize(bytes: Buffer, at = 0): [number, number] {
  expect(bytes.subarray(at, at + 8).toString('hex')).toBe('89504e470d0a1a0a');
  return [bytes.readUInt32BE(at + 16), bytes.readUInt32BE(at + 20)];
}

function icoSizes(bytes: Buffer): number[] {
  expect(bytes.readUInt16LE(2)).toBe(1);
  const count = bytes.readUInt16LE(4);
  return Array.from({ length: count }, (_, index) => {
    const entry = 6 + 16 * index;
    const size = bytes.readUInt8(entry) || 256;
    const [width, height] = pngSize(bytes, bytes.readUInt32LE(entry + 12));
    expect([width, height]).toEqual([size, size]);
    return size;
  });
}

/** Decodes an 8-bit RGBA PNG (what the rasteriser writes) into its pixels. */
function decodeRgba(bytes: Buffer): { width: number; pixels: Uint8Array } {
  const [width, height] = pngSize(bytes);
  expect([bytes.readUInt8(24), bytes.readUInt8(25)], 'bit depth 8, colour type RGBA').toEqual([8, 6]);
  const idat: Buffer[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x] as number;
      const a = x >= 4 ? (pixels[y * stride + x - 4] as number) : 0;
      const b = y > 0 ? (pixels[(y - 1) * stride + x] as number) : 0;
      const c = x >= 4 && y > 0 ? (pixels[(y - 1) * stride + x - 4] as number) : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const predictor = [0, a, b, (a + b) >> 1, paeth][filter] as number;
      pixels[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  return { width, pixels };
}

function hex(pixels: Uint8Array, index: number): string {
  return `#${[0, 1, 2].map((offset) => (pixels[index * 4 + offset] as number).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

let fresh: Map<string, Buffer>;

beforeAll(async () => {
  fresh = await generateIcons();
});

describe('UI.86 icon exports', () => {
  it('exports match the README and the checked-in files', () => {
    const listed = readmeExports();
    expect(listed.map((entry) => entry.file).sort()).toEqual([...fresh.keys()].sort());
    expect(listed.length).toBe(7);

    for (const { file, sizes } of listed) {
      const path = join(PUBLIC_DIR, file);
      expect(existsSync(path), `${file} is checked in`).toBe(true);
      const checkedIn = readFileSync(path);
      expect(checkedIn.equals(fresh.get(file) as Buffer), `${file} equals a fresh run of npm run icons`).toBe(true);

      if (file.endsWith('.png')) expect(pngSize(checkedIn)).toEqual([sizes[0], sizes[0]]);
      if (file.endsWith('.ico')) expect(icoSizes(checkedIn)).toEqual([16, 32, 48]);
      if (file.endsWith('.svg')) expect(sizes).toEqual([]);
    }

    // Mark on Paper with no transparency; the maskable icon on Threshold Teal; the badge one colour.
    for (const file of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
      const { pixels } = decodeRgba(fresh.get(file) as Buffer);
      expect(
        pixels.filter((_, index) => index % 4 === 3).every((alpha) => alpha === 255),
        file,
      ).toBe(true);
      expect(hex(pixels, 0)).toBe(PAPER);
    }
    const maskable = decodeRgba(fresh.get('icon-maskable-512.png') as Buffer).pixels;
    expect(hex(maskable, 0)).toBe(TEAL);
    const badge = decodeRgba(fresh.get('badge-96.png') as Buffer).pixels;
    expect(badge[3]).toBe(0);
    const colours = new Set<string>();
    for (let index = 0; index < badge.length / 4; index++)
      if (badge[index * 4 + 3] === 255) colours.add(hex(badge, index));
    expect([...colours]).toHaveLength(1);
  });

  it('geometry is unchanged', () => {
    const light = readMark('doorway-voice.svg');
    const dark = readMark('doorway-voice-on-dark.svg');
    for (const mark of [light, dark]) {
      expect(mark.arch).toBe(ARCH);
      expect(mark.bars).toEqual(BARS);
    }

    const favicon = readFileSync(join(PUBLIC_DIR, 'favicon.svg'), 'utf8');
    expect(favicon).toContain('viewBox="0 0 64 64"');
    const paths = favicon.match(/<path\b[^>]*\/>/g) ?? [];
    const rects = favicon.match(/<rect\b[^>]*\/>/g) ?? [];
    expect(paths).toHaveLength(1);
    expect(paths[0]).toContain(ARCH);
    expect(paths[0]).toContain('fill="none"');
    expect(rects).toHaveLength(3);
    for (const [index, rect] of rects.entries()) expect(rect).toContain(BARS[index]);
    // The accent is the middle bar only, in both schemes.
    expect(rects.map((rect) => /class="(\w+)"/.exec(rect)?.[1])).toEqual(['bar', 'voice', 'bar']);
    expect(favicon).toContain(`.voice{fill:${light.colours.voice}}`);
    expect(favicon).toMatch(
      new RegExp(
        `@media \\(prefers-color-scheme: dark\\)\\{[^}]*stroke:${dark.colours.arch}.*fill:${dark.colours.voice}`,
      ),
    );
    // No transform, gradient, filter or animation on the favicon mark.
    expect(favicon).not.toMatch(/transform|Gradient|filter|animate/);
  });
});
