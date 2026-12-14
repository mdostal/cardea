// C4.60 (c4-a2a-exposure): only `src/adapters/channel/a2a/` imports the A2A SDK, at an exact version,
// and the SDK's optional Express is in no workspace.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile, readJson } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const BOUNDARY = ['adapters', 'channel', 'a2a'].join(sep) + sep;

const importers = (dir: string): string[] =>
  listSourceFiles(dir)
    .filter((file) =>
      collectModuleReferences(parseFile(file)).some(({ specifier }) => /^@a2a-js\/sdk(\/|$)/.test(specifier)),
    )
    .map((file) => relative(dir, file))
    .sort();

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Lock {
  packages: Record<string, { version?: string; license?: string; hasInstallScript?: boolean; workspaces?: string[] }>;
}

describe('A2A SDK boundary', () => {
  it('one boundary, exact pin, no express', () => {
    const found = importers(appSrc);
    expect(found.length).toBeGreaterThan(0);
    for (const file of found) expect(file.startsWith(BOUNDARY), file).toBe(true);
    expect(importers(join(repoRoot, 'packages', 'conversation', 'src'))).toEqual([]);

    const lock = readJson(join(repoRoot, 'package-lock.json')) as unknown as Lock;
    const workspaces = Object.keys(lock.packages).filter((path) => !path.includes('node_modules'));
    expect(workspaces).toEqual(expect.arrayContaining(['', 'apps/receptionist', 'packages/conversation']));
    const pins: Record<string, string> = {};
    for (const path of workspaces) {
      const manifest = readJson(join(repoRoot, path, 'package.json')) as Record<string, Record<string, string>>;
      for (const block of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        expect(Object.keys(manifest[block] ?? {}), `${path} ${block}`).not.toContain('express');
        const pin = manifest[block]?.['@a2a-js/sdk'];
        if (pin !== undefined) pins[path] = pin;
      }
    }
    expect(Object.keys(pins)).toEqual(['apps/receptionist']);
    expect(pins['apps/receptionist']).toMatch(/^\d+\.\d+\.\d+$/);
    const installed = Object.entries(lock.packages).filter(([path]) => path.endsWith('node_modules/@a2a-js/sdk'));
    expect(installed).toHaveLength(1);
    expect(installed[0]?.[1]).toMatchObject({ version: pins['apps/receptionist'], license: 'Apache-2.0' });
    expect(installed[0]?.[1].hasInstallScript).toBeUndefined();

    // A planted importer elsewhere is caught.
    const dir = mkdtempSync(join(tmpdir(), 'cardea-a2a-sdk-'));
    scratch.push(dir);
    mkdirSync(join(dir, 'core'));
    writeFileSync(join(dir, 'core', 'planted.ts'), "export const load = () => import('@a2a-js/sdk/server');\n");
    expect(importers(dir)).toEqual([join('core', 'planted.ts')]);
  });
});
