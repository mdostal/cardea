import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { appEngineEntryFindings, lockstepFindings, readJson } from '../../../../test/support/source-scan.js';

const appDir = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const engineDir = join(repoRoot, 'packages', 'conversation');

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fake application source tree beside a real-looking engine path, in TMPDIR. */
function plantedApp(contents: string): { src: string; engine: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-entry-'));
  scratch.push(dir);
  const src = join(dir, 'apps', 'receptionist', 'src');
  const engine = join(dir, 'packages', 'conversation');
  mkdirSync(join(src, 'core'), { recursive: true });
  mkdirSync(join(engine, 'src'), { recursive: true });
  writeFileSync(join(src, 'core', 'planted.ts'), contents);
  return { src, engine };
}

describe('application to engine boundary', () => {
  it('application reaches the engine only through its entries', () => {
    expect(appEngineEntryFindings(join(appDir, 'src'), engineDir)).toEqual([]);
  });

  it.each([
    "import { Secret } from '@cardea/conversation';\nexport { Secret };\n",
    "import * as t from '@cardea/conversation/testing';\nexport { t };\n",
  ])('accepts an entry import: %s', (contents) => {
    const { src, engine } = plantedApp(contents);
    expect(appEngineEntryFindings(src, engine)).toEqual([]);
  });

  it.each([
    '@cardea/conversation/src/secret.js',
    '@cardea/conversation/dist/index.js',
    '@cardea/conversation/package.json',
    '../../../../packages/conversation/src/index.js',
    'packages/conversation/src/index.js',
  ])('fails on a planted deep path: %s', (specifier) => {
    const { src, engine } = plantedApp(`export * from '${specifier}';\n`);
    expect(appEngineEntryFindings(src, engine)).not.toEqual([]);
  });

  it('application pins the exact engine version', () => {
    const engine = readJson(join(engineDir, 'package.json'));
    const app = readJson(join(appDir, 'package.json'));
    const root = readJson(join(repoRoot, 'package.json'));
    expect(lockstepFindings(engine, app, [root])).toEqual([]);

    // Lockstep: bumping only one side fails.
    expect(lockstepFindings({ ...engine, version: '0.1.0-dev.99' }, app)).not.toEqual([]);
    const bumpedApp = {
      ...app,
      dependencies: { ...(app.dependencies as object), '@cardea/conversation': '0.1.0-dev.99' },
    };
    expect(lockstepFindings(engine, bumpedApp)).not.toEqual([]);
    const ranged = {
      ...app,
      dependencies: { ...(app.dependencies as object), '@cardea/conversation': `^${String(engine.version)}` },
    };
    expect(lockstepFindings(engine, ranged)).not.toEqual([]);
    const workspace = {
      ...app,
      dependencies: { ...(app.dependencies as object), '@cardea/conversation': 'workspace:*' },
    };
    expect(lockstepFindings(engine, workspace)).not.toEqual([]);
  });
});
