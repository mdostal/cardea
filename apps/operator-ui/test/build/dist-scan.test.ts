// @vitest-environment node
// Builds the app into a scratch directory with the real vite config and scans the output.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
let outDir = '';

/**
 * Addresses that appear in the bundle as plain text and are never loaded: XML namespaces that React
 * uses to create SVG elements, the React error-decoder link inside its production error message, and
 * the link inside a Workbox console warning in the service worker runtime.
 */
const TEXT_ONLY = [
  /^http:\/\/www\.w3\.org\/(2000\/svg|1999\/xlink|XML\/1998\/namespace|1998\/Math\/MathML)$/,
  /^https:\/\/react\.dev\/errors\/$/,
  /^https:\/\/bit\.ly\/wb-precache$/,
  // In the 3D face's chunk (PANT-3421): the XHTML namespace, a VRM licence's name, a comment in a shader, and
  // two regular expressions that read like an address.
  /^http:\/\/www\.w3\.org\/1999\/xhtml$/,
  /^https:\/\/vrm\.dev\/licenses\/1\.0\/$/,
  /^http:\/\/hacksoflife\.blogspot\.ch\/2009\/11\/per-pixel-tangent-space-normal-mapping\.html$/,
  /^\/\/i\.test/,
  // The example address a page shows for reading a company's website (PANT-3518).
  /^https:\/\/www\.example\.com\/$/,
  // PANT-3536: the link to Flayr's key page on the Characters screen. The person clicks it to open Flayr in a new
  // tab; the page never loads anything from it.
  /^https:\/\/flayr\.social\/developers$/,
  // PANT-3606: the two Tailscale pages a person clicks to while setting up a private address, and the example address
  // in the text field. The page loads nothing from them.
  /^https:\/\/tailscale\.com\/download$/,
  /^https:\/\/login\.tailscale\.com\/admin\/dns$/,
  /^https:\/\/desk\.home\.example$/,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'operator-ui-dist-'));
  // Vitest sets NODE_ENV=test, which would give React's development bundle; build as `npm run build` does.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root,
      configFile: join(root, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}, 120_000);

describe('UI.23 dist scan', () => {
  it('the app has one style sheet, its parts in the order main.tsx imports them (PANT-4315)', () => {
    const sheets = [
      ...readFileSync(join(outDir, 'index.html'), 'utf8').matchAll(/<link rel="stylesheet"[^>]*href="\.\/([^"]+)"/g),
    ];
    expect(sheets).toHaveLength(1);
    const css = readFileSync(join(outDir, sheets[0]?.[1] ?? ''), 'utf8');
    // One name that only that file has, for each: tokens.css, base.css, motion.css.
    const at = ['--touch:', '.btn-primary', 'interpolate-size'].map((name) => css.indexOf(name));
    expect(at.every((place) => place >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('dist is self-contained', () => {
    const all = files(outDir);
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');

    // index.html: scripts and styles come from files only.
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag, 'inline script').toMatch(/\bsrc=/);
    expect(html).not.toMatch(/<script\b[^>]*>[^<\s]/);
    expect(html, 'inline style').not.toMatch(/<style\b/i);
    expect(html, 'style attribute').not.toMatch(/\sstyle=/i);
    expect(html, 'inline event handler').not.toMatch(/\son[a-z]+=/i);
    expect(all.some((file) => file.endsWith('.js'))).toBe(true);
    expect(all.some((file) => file.endsWith('.css'))).toBe(true);

    const problems: string[] = [];
    for (const file of all) {
      const text = readFileSync(file, 'utf8');
      const name = relative(outDir, file);
      if (text.includes('CARDEA_UI_DEV_HEADER_FILE')) problems.push(`${name}: development header variable`);
      if (text.includes('dev-proxy')) problems.push(`${name}: development session stand-in`);
      if (/\.map$/.test(name)) problems.push(`${name}: source map`);
      for (const [address] of text.matchAll(/(?:https?:|wss?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)\\]*/gi)) {
        if (!TEXT_ONLY.some((allowed) => allowed.test(address))) problems.push(`${name}: ${address}`);
      }
      if (/@import\s/.test(text) && name.endsWith('.css')) problems.push(`${name}: @import`);
    }
    expect(problems).toEqual([]);
  });
});
