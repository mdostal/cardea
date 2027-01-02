#!/usr/bin/env node
// Checks package-lock.json without the network:
//   1. every installed package resolves to https://registry.npmjs.org/ and nowhere else, except the few
//      reviewed packages below that are pinned to one commit's tarball;
//   2. every installed package carries an integrity hash (sha512);
//   3. the packages that ship an install script are exactly the reviewed list below. Cardea never runs
//      install scripts (.npmrc sets ignore-scripts=true, and every documented install passes
//      --ignore-scripts), so a new name here is a dependency that expects to run code at install time
//      and must be read before it is accepted.
//
//   node scripts/lockfile-check.mjs [--lockfile <file>]
//
// Exit 0 when sound, 1 on a finding, 2 on a usage error.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const REGISTRY = 'https://registry.npmjs.org/';

/**
 * Packages with an install script, each with why Cardea works without running it. Reviewed 2027-01-01.
 * A name is listed once, whatever its version.
 */
export const INSTALL_SCRIPTS = {
  '@livekit/local-inference':
    'Downloads model files; Cardea ships without them and the adapter fetches what it needs at run time.',
  esbuild: 'Only verifies its own platform binary, which comes as an optional dependency.',
  fsevents: 'macOS file watching for the development tools; its prebuilt binary is in the package.',
  'onnxruntime-node': 'Downloads optional GPU binaries; the CPU binaries are in the package (.npmrc).',
};

/**
 * Packages that resolve outside the registry, each to one commit's tarball and nothing else. The URL must
 * name a full commit sha, so the integrity hash pins the same bytes for good. Reviewed 2027-01-02.
 */
export const PINNED_TARBALLS = {
  'dostal-tools': {
    url: /^https:\/\/codeload\.github\.com\/mdostal\/dostal-tools\/tar\.gz\/[0-9a-f]{40}$/,
    reason: 'The shared container-check and check-pr-body (PANT-4779); a dev dependency, never in a release.',
  },
};

/** The problems of a parsed lockfile, as sentences. */
export function lockfileProblems(lock, reviewed = INSTALL_SCRIPTS) {
  const problems = [];
  if (lock?.lockfileVersion !== 3 || typeof lock.packages !== 'object')
    return ['package-lock.json is not a version 3 lockfile'];
  const withScripts = new Set();
  for (const [path, entry] of Object.entries(lock.packages)) {
    // The root, the workspaces themselves and their links are this repository, not downloads.
    if (path === '' || entry.link === true || !path.includes('node_modules/')) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const pinned = path === `node_modules/${name}` ? PINNED_TARBALLS[name] : undefined;
    const fromPin = pinned !== undefined && typeof entry.resolved === 'string' && pinned.url.test(entry.resolved);
    if (!fromPin && (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(REGISTRY)))
      problems.push(`${path}: resolves outside ${REGISTRY}`);
    if (typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity))
      problems.push(`${path}: has no sha512 integrity hash`);
    if (entry.hasInstallScript === true) withScripts.add(name);
  }
  for (const name of [...withScripts].sort())
    if (!(name in reviewed))
      problems.push(`${name}: ships an install script and is not in the reviewed list (scripts/lockfile-check.mjs)`);
  for (const name of Object.keys(reviewed).sort())
    if (!withScripts.has(name))
      problems.push(`${name}: is in the reviewed list but no longer ships an install script; remove it`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let options;
  try {
    options = parseArgs({ options: { lockfile: { type: 'string' } }, allowPositionals: false }).values;
  } catch (error) {
    process.stderr.write(
      `lockfile-check: ${error.message}\nusage: node scripts/lockfile-check.mjs [--lockfile <file>]\n`,
    );
    process.exit(2);
  }
  const file = options.lockfile ?? fileURLToPath(new URL('../package-lock.json', import.meta.url));
  let lock;
  try {
    lock = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    process.stderr.write(`lockfile-check: cannot read ${file}: ${error.message}\n`);
    process.exit(2);
  }
  const problems = lockfileProblems(lock);
  for (const line of problems) console.log(`lockfile-check: ${line}`);
  if (problems.length > 0) process.exit(1);
  const count = Object.keys(lock.packages).filter((path) => path.includes('node_modules/')).length;
  console.log(
    `lockfile-check: ok (${count} packages, all from ${REGISTRY} or a reviewed commit pin, with an integrity hash; ${Object.keys(INSTALL_SCRIPTS).length} reviewed install scripts, none run)`,
  );
}
