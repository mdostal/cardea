// The engine boundary (D22) as failing tests. Lint, not a sandbox: these
// checks read source and manifests; a dependency or a prototype trick can
// still reach the host at run time.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ENGINE_BANNED_GLOBALS,
  engineAmbientFindings,
  engineDependencyFindings,
  engineImportFindings,
  engineManifestShapeFindings,
  readJson,
} from '../../../test/support/source-scan.js';

const engineDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const engineSrc = join(engineDir, 'src');

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A temp copy of the engine source (TMPDIR points outside the repository) with one planted file. */
function plantedCopy(fileName: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-boundary-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  cpSync(engineSrc, src, { recursive: true });
  mkdirSync(dirname(join(src, fileName)), { recursive: true });
  writeFileSync(join(src, fileName), contents);
  return src;
}

const bareBuiltins = builtinModules.filter((name) => !name.startsWith('node:'));
const prefixedBuiltins = [
  ...new Set(builtinModules.map((name) => (name.startsWith('node:') ? name : `node:${name}`))),
].filter((name) => name !== 'node:crypto' && name !== 'node:events');

const BANNED_SPECIFIERS = [
  'apps/receptionist/src/core/version.js',
  '../../../apps/receptionist/src/core/version.js',
  '../../apps/receptionist/package.json',
  '@cardea/receptionist',
  'fastify',
  'pino',
  'node:sqlite',
  'node:http',
  'node:readline',
  'node:fs',
  'node:path',
  '/abs/apps/receptionist/src/core/version.js',
  'file:///abs/apps/receptionist/src/core/version.js',
  '.',
  '..',
  'zod/v4/core',
  ...bareBuiltins,
  ...prefixedBuiltins,
];

// Every syntactic form that names a module, so a re-export or a type-only import cannot slip past.
const IMPORT_FORMS: Array<[string, (spec: string) => string]> = [
  ['import default', (s) => `import x from '${s}';\nexport { x };\n`],
  ['import namespace', (s) => `import * as x from '${s}';\nexport { x };\n`],
  ['side-effect import', (s) => `import '${s}';\n`],
  ['type-only import', (s) => `import type { X } from '${s}';\nexport type Y = X;\n`],
  ['export star', (s) => `export * from '${s}';\n`],
  ['export named from', (s) => `export { a } from '${s}';\n`],
  ['export type from', (s) => `export type { A } from '${s}';\n`],
  ['import equals require', (s) => `import x = require('${s}');\nexport { x };\n`],
  ['import type node', (s) => `export type T = import('${s}').X;\n`],
  ['ambient module', (s) => `declare module '${s}' {}\n`],
  ['export as default from', (s) => `export { default } from '${s}';\n`],
  ['export namespace from', (s) => `export * as ns from '${s}';\n`],
  ['import with attributes', (s) => `import x from '${s}' with { type: 'json' };\nexport { x };\n`],
  ['template-literal dynamic import', (s) => `export const m = import(\`${s}\`);\n`],
  ['escaped specifier', (s) => `export * from '${s.replace('f', '\\u0066')}';\n`],
];

describe('engine boundary (lint, not a sandbox)', () => {
  it('engine imports only relative, zod and allowlisted built-ins', () => {
    expect(engineImportFindings(engineSrc)).toEqual([]);
  });

  it.each(BANNED_SPECIFIERS)('fails on a planted banned import: %s', (specifier) => {
    const src = plantedCopy('planted.ts', `import x from '${specifier}';\nexport { x };\n`);
    expect(engineImportFindings(src)).not.toEqual([]);
  });

  it.each(IMPORT_FORMS)('fails on a planted banned import written as %s', (_form, write) => {
    const src = plantedCopy('planted.ts', write('node:fs'));
    expect(engineImportFindings(src)).not.toEqual([]);
  });

  it.each([
    ['triple-slash types reference', '/// <reference types="node" />\nexport {};\n'],
    ['triple-slash lib reference', '/// <reference lib="dom" />\nexport {};\n'],
    ['planted JavaScript file', "import fs from 'node:fs';\nexport { fs };\n", 'planted.js'],
    ['nested directory', "export * from 'node:child_process';\n", 'deep/planted.ts'],
  ])('fails on a planted banned import written as %s', (_form, contents, fileName = 'planted.ts') => {
    const src = plantedCopy(fileName, contents);
    expect(engineImportFindings(src)).not.toEqual([]);
  });

  it('accepts the allowlisted specifiers in a planted copy', () => {
    const src = plantedCopy(
      'planted.ts',
      "import { z } from 'zod';\nimport { randomBytes } from 'node:crypto';\nimport { EventEmitter } from 'node:events';\nimport { Secret } from './secret.js';\nexport { z, randomBytes, EventEmitter, Secret };\n",
    );
    expect(engineImportFindings(src)).toEqual([]);
  });

  it('engine source uses no ambient host access', () => {
    expect(engineAmbientFindings(engineSrc)).toEqual([]);
  });

  const AMBIENT_PLANTS: Array<[string, string]> = [
    ...ENGINE_BANNED_GLOBALS.map((name): [string, string] => [name, `export const planted = typeof ${name};\n`]),
    ['import.meta', 'export const planted = import.meta.url;\n'],
    ['import( expression', "export const planted = import('zod');\n"],
    ['import( with a computed specifier', 'const m = "zo" + "d";\nexport const planted = import(m);\n'],
    ['renamed global object', 'const g = globalThis;\nexport const planted = g;\n'],
    [
      'computed property on a global',
      "declare const g: Record<string, unknown>;\nexport const planted = g['process'];\n",
    ],
    ['destructured global', 'export const { fetch: planted } = { fetch: 1 };\n'],
    ['unicode-escaped identifier', 'export const planted = typeof \\u0070rocess;\n'],
    ['new Function', "export const planted = new Function('return 1');\n"],
    ['indirect eval', "export const planted = (0, eval)('1');\n"],
  ];

  it.each(AMBIENT_PLANTS)('fails on each planted identifier: %s', (_name, contents) => {
    const src = plantedCopy('planted.ts', contents);
    expect(engineAmbientFindings(src)).not.toEqual([]);
  });

  it('engine runtime dependencies are exactly the zod peer', () => {
    const manifest = readJson(join(engineDir, 'package.json'));
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.optionalDependencies ?? {}).toEqual({});
    expect(Object.keys(manifest.peerDependencies as object)).toEqual(['zod']);
    expect(Object.keys((manifest.devDependencies ?? {}) as object).filter((name) => name !== 'zod')).toEqual([]);
    for (const tool of ['typescript', 'vitest', '@biomejs/biome', '@types/node']) {
      expect(JSON.stringify(manifest)).not.toContain(`"${tool}"`);
    }
    const lock = readJson(join(repoRoot, 'package-lock.json'));
    const subtree = Object.keys(lock.packages as object).filter((key) => key.startsWith('packages/conversation/'));
    expect(subtree.filter((key) => key !== 'packages/conversation/node_modules/zod')).toEqual([]);
  });

  it('exports carry types conditions and the engine has no engines field', () => {
    expect(engineManifestShapeFindings(readJson(join(engineDir, 'package.json')))).toEqual([]);
  });

  it('only zod appears in any dependency field or the lockfile subtree', () => {
    const manifest = readJson(join(engineDir, 'package.json'));
    const lock = readJson(join(repoRoot, 'package-lock.json'));
    expect(engineDependencyFindings(manifest, lock)).toEqual([]);
  });

  type Plant = (manifest: Record<string, unknown>, lock: { packages: Record<string, Record<string, unknown>> }) => void;
  const DEPENDENCY_PLANTS: Array<[string, Plant]> = [
    ['dependencies', (m) => Object.assign(m, { dependencies: { 'left-pad': '1.3.0' } })],
    [
      'devDependencies',
      (m) => Object.assign(m, { devDependencies: { ...(m.devDependencies as object), typescript: '5.9.3' } }),
    ],
    [
      'peerDependencies',
      (m) => Object.assign(m, { peerDependencies: { ...(m.peerDependencies as object), 'left-pad': '^1' } }),
    ],
    ['optionalDependencies', (m) => Object.assign(m, { optionalDependencies: { 'left-pad': '1.3.0' } })],
    ['bundledDependencies', (m) => Object.assign(m, { bundledDependencies: ['left-pad'] })],
    ['bundleDependencies', (m) => Object.assign(m, { bundleDependencies: ['left-pad'] })],
    ['overrides', (m) => Object.assign(m, { overrides: { 'left-pad': '1.3.0' } })],
    ['nested overrides', (m) => Object.assign(m, { overrides: { zod: { 'left-pad': '1.3.0' } } })],
    [
      'lockfile subtree package',
      (_m, l) => Object.assign(l.packages, { 'packages/conversation/node_modules/left-pad': { version: '1.3.0' } }),
    ],
    [
      'lockfile engine entry',
      (_m, l) => {
        const entry = l.packages['packages/conversation'] ?? {};
        entry.dependencies = { 'left-pad': '1.3.0' };
        l.packages['packages/conversation'] = entry;
      },
    ],
  ];

  it.each(DEPENDENCY_PLANTS)('fails on a planted dependency in %s', (_field, plant) => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-deps-'));
    scratch.push(dir);
    const manifest = readJson(join(engineDir, 'package.json'));
    const lock = readJson(join(repoRoot, 'package-lock.json')) as { packages: Record<string, Record<string, unknown>> };
    plant(manifest, lock);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock));
    const findings = engineDependencyFindings(
      readJson(join(dir, 'package.json')),
      readJson(join(dir, 'package-lock.json')),
    );
    expect(findings).not.toEqual([]);
  });

  it('the engine README says the check is lint, not a sandbox', () => {
    expect(readFileSync(join(engineDir, 'README.md'), 'utf8')).toContain('lint, not a sandbox');
  });
});
