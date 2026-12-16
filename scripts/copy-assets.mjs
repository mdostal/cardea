#!/usr/bin/env node
// Copies the non-TypeScript assets that ship in a package (the `.sql` migrations, the default character, the room sound clips and their NOTICE) from
// `src/` to the same place under `dist/`; `npm run build` runs it after `tsc -b`.
// Usage: node scripts/copy-assets.mjs [package-dir ...]   (default: every apps/* and packages/* package)
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET = /(?:\.(?:sql|yaml|png|wav)|^NOTICE)$/;
const root = fileURLToPath(new URL('..', import.meta.url));

function packageDirs() {
  return ['apps', 'packages'].flatMap((group) => {
    const dir = join(root, group);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name));
  });
}

function* assets(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* assets(path);
    else if (entry.isFile() && ASSET.test(entry.name)) yield path;
  }
}

const args = process.argv.slice(2);
const dirs = args.length > 0 ? args.map((dir) => resolve(dir)) : packageDirs();
let copied = 0;
for (const dir of dirs) {
  const src = join(dir, 'src');
  if (!existsSync(src)) continue;
  for (const file of assets(src)) {
    const target = join(dir, 'dist', relative(src, file));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
    copied += 1;
  }
}
console.log(`copy-assets: ${copied} file(s) copied`);
