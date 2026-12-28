// Boundary and manifest test for the Chat SDK (c4-slack-adapter, C4.34):
// - Only files under `apps/receptionist/src/adapters/channel/chat-sdk/` import `chat`, `@chat-adapter/*` or
//   a platform's own client (`@slack/*`).
// - `apps/receptionist/package.json` pins each of those packages to an exact version with no range.
// - Every `@chat-adapter/*` package is at the exact version of `chat`.
// - Names no platform, so later adapters (Telegram, Discord) do not edit it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  engineDependencyFindings,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

const BOUNDARY_PREFIX = ['adapters', 'channel', 'chat-sdk'].join(sep) + sep;
const EXACT_SEMVER = /^\d+\.\d+\.\d+$/;

const isChatSdk = (specifier: string) => specifier === 'chat' || /^(chat|@chat-adapter|@slack)\//.test(specifier);

function chatSdkImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isChatSdk(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('Chat SDK boundary', () => {
  it('one boundary, exact pins', () => {
    const importers = chatSdkImporters(appSrc);
    expect(importers.length).toBeGreaterThan(0);
    for (const file of importers) {
      expect(file.startsWith(BOUNDARY_PREFIX)).toBe(true);
    }

    // Engine stays free of Chat SDK dependencies.
    const engine = readJson(join(repoRoot, 'packages', 'conversation', 'package.json'));
    const lockfile = readJson(join(repoRoot, 'package-lock.json'));
    expect(engineDependencyFindings(engine, lockfile)).toEqual([]);

    // Exact version pins in apps/receptionist/package.json, all @chat-adapter/* matching `chat`.
    const appPkg = readJson(join(repoRoot, 'apps', 'receptionist', 'package.json')) as {
      dependencies?: Record<string, string>;
    };
    const deps = appPkg.dependencies ?? {};
    const chatVersion = deps.chat;
    expect(chatVersion).toBeDefined();
    expect(chatVersion).toMatch(EXACT_SEMVER);

    const adapterEntries = Object.entries(deps).filter(([name]) => name.startsWith('@chat-adapter/'));
    expect(adapterEntries.length).toBeGreaterThan(0);
    for (const [, version] of adapterEntries) {
      expect(version).toMatch(EXACT_SEMVER);
      expect(version).toBe(chatVersion);
    }

    // Planted importer outside the boundary is caught.
    for (const planted of [
      "import { Chat } from 'chat';\nexport { Chat };\n",
      "export { createMemoryState } from '@chat-adapter/state-memory';\n",
      "export const load = () => import('@chat-adapter/example');\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-chat-sdk-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'core'));
      writeFileSync(join(dir, 'core', 'planted.ts'), planted);
      expect(chatSdkImporters(dir)).toEqual([join('core', 'planted.ts')]);
    }
  });
});
