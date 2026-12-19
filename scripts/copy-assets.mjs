#!/usr/bin/env node
// Copies the non-TypeScript assets that ship in a package (the `.sql` migrations, the default character, the room sound clips and their NOTICE) from
// `src/` to the same place under `dist/`; `npm run build` runs it after `tsc -b`.
// A `.sql` file under `dist/` whose source is gone is removed, so a renamed migration does not ship
// twice and run twice (PANT-3076). Other files in `dist/` are left alone: a bundler may write them.
// Usage: node scripts/copy-assets.mjs [package-dir ...]   (default: every apps/* and packages/* package)
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET = /(?:\.(?:sql|yaml|png|wav)|^NOTICE)$/;
/** The assets only this script writes into dist, so a stale one is safe to remove. */
const PRUNED = /\.sql$/;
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

function* assets(dir, pattern = ASSET) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* assets(path, pattern);
    else if (entry.isFile() && pattern.test(entry.name)) yield path;
  }
}

const args = process.argv.slice(2);
const dirs = args.length > 0 ? args.map((dir) => resolve(dir)) : packageDirs();
let copied = 0;
let removed = 0;
for (const dir of dirs) {
  const src = join(dir, 'src');
  if (!existsSync(src)) continue;
  const dist = join(dir, 'dist');
  for (const file of assets(src)) {
    const target = join(dist, relative(src, file));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
    copied += 1;
  }
  if (!existsSync(dist)) continue;
  for (const file of [...assets(dist, PRUNED)]) {
    if (existsSync(join(src, relative(dist, file)))) continue;
    rmSync(file);
    removed += 1;
  }
}
console.log(`copy-assets: ${copied} file(s) copied${removed > 0 ? `, ${removed} stale file(s) removed` : ''}`);
