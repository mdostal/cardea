#!/usr/bin/env node
// Copies the non-TypeScript assets that ship in a package (the `.sql` migrations, the default character, the room sound clips and their NOTICE) from
// `src/` to the same place under `dist/`; `npm run build` runs it after `tsc -b`.
// A `.sql` file under `dist/` whose source is gone is removed, so a renamed migration does not ship
// twice and run twice (PANT-3076). Other files in `dist/` are left alone: a bundler may write them.
// The receptionist package also gets the guides for AI agents from the root of the repository: `skills/`, AGENTS.md
// and llms.txt, which `cardea mcp` serves as prompts and resources (PANT-3396). `dist/skills` is written afresh.
// It also gets the rule table of the personal-data scan (scripts/scan-rules.mjs and the scrub it reads) in
// `dist/share/`, so the lesson checker runs the same rules as the repository (s23-lesson-format, PANT-3495).
// Usage: node scripts/copy-assets.mjs [package-dir ...]   (default: every apps/* and packages/* package)
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET = /(?:\.(?:sql|yaml|png|wav)|^NOTICE)$/;
/** The assets only this script writes into dist, so a stale one is safe to remove. */
const PRUNED = /\.sql$/;
const root = fileURLToPath(new URL('..', import.meta.url));
const GUIDES = ['skills', 'AGENTS.md', 'llms.txt'];
const SCAN_RULES = ['scan-rules.mjs', 'scrub-host-paths.mjs'];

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
  if (dir === join(root, 'apps', 'receptionist')) {
    // The same static module must resolve in npm tarballs, containers and compiled releases.
    const updater = 'update/shared-updater';
    if (existsSync(join(src, updater))) {
      cpSync(join(src, updater), join(dist, updater), { recursive: true, filter: (path) => !path.endsWith('.d.ts') });
    }
    for (const guide of GUIDES) {
      const target = join(dist, guide);
      rmSync(target, { recursive: true, force: true });
      mkdirSync(dist, { recursive: true });
      cpSync(join(root, guide), target, { recursive: true });
      copied += 1;
    }
    mkdirSync(join(dist, 'share'), { recursive: true });
    for (const name of SCAN_RULES) {
      copyFileSync(join(root, 'scripts', name), join(dist, 'share', name));
      copied += 1;
    }
  }
  if (!existsSync(dist)) continue;
  for (const file of [...assets(dist, PRUNED)]) {
    if (existsSync(join(src, relative(dist, file)))) continue;
    rmSync(file);
    removed += 1;
  }
}
console.log(`copy-assets: ${copied} file(s) copied${removed > 0 ? `, ${removed} stale file(s) removed` : ''}`);
