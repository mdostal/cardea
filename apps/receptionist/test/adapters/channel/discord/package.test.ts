// C4.87: @chat-adapter/discord is imported only under adapters/channel/chat-sdk/
// and pinned to the same exact version as chat.
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  listSourceFiles,
  parseFile,
  readJson,
} from '../../../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../../../src', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../../..', import.meta.url));
const BOUNDARY_PREFIX = ['adapters', 'channel', 'chat-sdk'].join(sep) + sep;
const EXACT_SEMVER = /^\d+\.\d+\.\d+$/;

describe('channel.discord package', () => {
  it('package inside the boundary', () => {
    const appPkg = readJson(join(repoRoot, 'apps', 'receptionist', 'package.json')) as {
      dependencies?: Record<string, string>;
    };
    const deps = appPkg.dependencies ?? {};
    expect(deps.chat).toMatch(EXACT_SEMVER);
    expect(deps['@chat-adapter/discord']).toBe(deps.chat);

    const importers = new Set<string>();
    for (const file of listSourceFiles(appSrc)) {
      for (const ref of collectModuleReferences(parseFile(file))) {
        if (ref.specifier === '@chat-adapter/discord' || ref.specifier.startsWith('@chat-adapter/discord/')) {
          importers.add(relative(appSrc, file));
        }
      }
    }
    expect(importers.size).toBeGreaterThan(0);
    for (const file of importers) {
      expect(file.startsWith(BOUNDARY_PREFIX)).toBe(true);
    }
  });
});
