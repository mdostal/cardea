#!/usr/bin/env node
// Makes every export listed in `.pHive/brand/logo/README.md` from the two Doorway Voice files and
// writes them to `public/`. The geometry is copied from the source files unchanged: an export only
// changes colours, adds a background and scales the whole mark with a `transform`. The rasteriser is
// `@resvg/resvg-wasm` (WebAssembly, so the same bytes on every machine and no native binary), with
// system fonts off. The outputs are checked in; `test/pwa/icons.test.ts` runs `generateIcons()` and
// fails when a checked-in file differs.
// Usage: node scripts/icons.mjs [public-dir]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const LOGO_DIR = here('../../../.pHive/brand/logo/');
export const PUBLIC_DIR = here('../public/');

export const PAPER = '#FAF8F4';
export const TEAL = '#14595C';
const WHITE = '#FFFFFF';

/** On a Threshold Teal panel: white arch and outer bars, the Lamplight middle bar (logo README). */
const ON_TEAL = { arch: WHITE, bar: WHITE, voice: '#E0A030' };
/** The badge is one colour; the platform uses its alpha only. */
const SILHOUETTE = { arch: WHITE, bar: WHITE, voice: WHITE };

const ATTRIBUTE = /([a-z-]+)="([^"]*)"/g;
const GEOMETRY = ['d', 'x', 'y', 'width', 'height', 'rx', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'];

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(ATTRIBUTE)].map(([, name, value]) => [name, value]));
}

/** The arch and the three bars of one source file, with its colours. */
export function readMark(file) {
  const svg = readFileSync(join(LOGO_DIR, file), 'utf8');
  const paths = svg.match(/<path\b[^>]*\/>/g) ?? [];
  const rects = svg.match(/<rect\b[^>]*\/>/g) ?? [];
  if (paths.length !== 1 || rects.length !== 3) throw new Error(`icons: ${file} is not one arch and three bars`);
  const arch = attributes(paths[0]);
  const bars = rects.map(attributes);
  const pick = (attrs) => GEOMETRY.filter((name) => name in attrs).map((name) => `${name}="${attrs[name]}"`);
  return {
    arch: pick(arch).join(' '),
    bars: bars.map((bar) => pick(bar).join(' ')),
    colours: { arch: arch.stroke, bar: bars[0].fill, voice: bars[1].fill },
  };
}

const light = () => readMark('doorway-voice.svg');
const dark = () => readMark('doorway-voice-on-dark.svg');

function sameGeometry(a, b) {
  if (a.arch !== b.arch || a.bars.join('|') !== b.bars.join('|')) {
    throw new Error('icons: the light and on-dark files have different geometry');
  }
}

/** The mark's elements coloured with `colours`, or with classes when `colours` is null. */
function elements(mark, colours) {
  const paint = (role, property) => (colours ? `${property}="${colours[role]}"` : `class="${role}"`);
  const [left, middle, right] = mark.bars;
  return [
    `<path ${mark.arch} fill="none" ${paint('arch', 'stroke')}/>`,
    `<rect ${left} ${paint('bar', 'fill')}/>`,
    `<rect ${middle} ${paint('voice', 'fill')}/>`,
    `<rect ${right} ${paint('bar', 'fill')}/>`,
  ];
}

/** The favicon: the light mark, switched to the on-dark colours under a dark colour scheme. */
export function faviconSvg() {
  const lightMark = light();
  const darkMark = dark();
  sameGeometry(lightMark, darkMark);
  const rules = (c) => `.arch{stroke:${c.arch}}.bar{fill:${c.bar}}.voice{fill:${c.voice}}`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">',
    '  <title>Cardea</title>',
    `  <style>${rules(lightMark.colours)}@media (prefers-color-scheme: dark){${rules(darkMark.colours)}}</style>`,
    ...elements(lightMark, null).map((line) => `  ${line}`),
    '</svg>',
    '',
  ].join('\n');
}

/** One raster: the mark scaled by `scale` about the centre, on `background` or transparent. */
function rasterSvg({ size, scale, background, colours }) {
  const mark = light();
  const offset = 32 * (1 - scale);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">`,
    background ? `<rect width="64" height="64" fill="${background}"/>` : '',
    `<g transform="translate(${offset} ${offset}) scale(${scale})">`,
    ...elements(mark, colours ?? mark.colours),
    '</g></svg>',
  ].join('');
}

let ready;
function wasm() {
  const require = createRequire(import.meta.url);
  ready ??= initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  return ready;
}

function render(spec) {
  const resvg = new Resvg(rasterSvg(spec), {
    fitTo: { mode: 'width', value: spec.size },
    font: { loadSystemFonts: false },
  });
  return Buffer.from(resvg.render().asPng());
}

/** An ICO file holding one PNG per size (supported by every browser that reads ICO). */
export function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs.map(({ png }) => png)]);
}

/** The `any` icons leave room around the mark so a rounded mask never touches the arch. */
const ANY_SCALE = 0.8;

/** Every export, by file name, as bytes. */
export async function generateIcons() {
  await wasm();
  const onPaper = (size) => render({ size, scale: ANY_SCALE, background: PAPER });
  const favicon = (size) => ({ size, png: render({ size, scale: 1 }) });
  return new Map([
    ['favicon.svg', Buffer.from(faviconSvg())],
    ['favicon.ico', ico([favicon(16), favicon(32), favicon(48)])],
    ['apple-touch-icon.png', onPaper(180)],
    ['icon-192.png', onPaper(192)],
    ['icon-512.png', onPaper(512)],
    ['icon-maskable-512.png', render({ size: 512, scale: 0.6, background: TEAL, colours: ON_TEAL })],
    ['badge-96.png', render({ size: 96, scale: 1, colours: SILHOUETTE })],
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out = PUBLIC_DIR] = process.argv.slice(2);
  for (const [name, bytes] of await generateIcons()) writeFileSync(join(out, name), bytes);
}
