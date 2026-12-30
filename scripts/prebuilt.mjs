// A release brings its compiled program (PANT-4303), so a small device that takes calls never compiles anything:
// compiling needs up to two gigabytes of memory and minutes of a processor that callers need.
//
// `prebuilt.json` at the root of a release says which sources its `dist` folders were made from. It is written by
// scripts/release-sign.mjs only and never lies in a checkout. While those sources are unchanged, `npm run build` has
// nothing to do; changed by hand, everything is compiled as before.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PREBUILT = 'prebuilt.json';
/** What must be there: the command, the operator page and the demo that `cardea demo` serves. */
const MADE = [
  'apps/receptionist/dist/cli/main.js',
  'apps/operator-ui/dist/index.html',
  'apps/operator-ui/dist-demo/index.html',
];
const TREES = ['apps', 'packages', 'scripts', 'skills'];
const FILES = /^(?:package(?:-lock)?\.json|tsconfig.*\.json|AGENTS\.md|llms\.txt)$/;
const NOT_A_SOURCE = /^(?:node_modules|dist|dist-.*|test|e2e|coverage)$/;

function filesOf(root, dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return NOT_A_SOURCE.test(entry.name) ? [] : filesOf(root, path);
    return entry.isFile() && !entry.name.endsWith('.tsbuildinfo') ? [path] : [];
  });
}

/** One checksum over every file the compiled program is made from. */
export function sourcesDigest(root) {
  const files = [
    ...readdirSync(root).filter((name) => FILES.test(name)),
    ...TREES.filter((dir) => existsSync(join(root, dir))).flatMap((dir) => filesOf(root, dir)),
  ].sort();
  const all = createHash('sha256');
  for (const file of files) {
    all.update(
      `${file}\0${createHash('sha256')
        .update(readFileSync(join(root, file)))
        .digest('hex')}\n`,
    );
  }
  return all.digest('hex');
}

export function writePrebuilt(root, version) {
  const missing = MADE.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0) throw new Error(`not compiled: ${missing.join(', ')}`);
  writeFileSync(join(root, PREBUILT), `${JSON.stringify({ version, sources: sourcesDigest(root) }, null, 2)}\n`);
}

/** Whether the compiled program in `root` was made from exactly the sources that lie there. */
export function isPrebuilt(root) {
  if (!MADE.every((file) => existsSync(join(root, file)))) return false;
  try {
    return JSON.parse(readFileSync(join(root, PREBUILT), 'utf8')).sources === sourcesDigest(root);
  } catch {
    return false;
  }
}
