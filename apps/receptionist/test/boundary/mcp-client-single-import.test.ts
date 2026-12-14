// M5.55: `@modelcontextprotocol/client` (and `@modelcontextprotocol/sdk`) is imported in one
// application file per adapter that speaks MCP (the memory adapter's wrapper, and the browser
// joiner's, j3-browser-join), and the engine keeps no MCP dependency.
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

/** The application files allowed to import the MCP client SDK (M5.55, J3.99, D33). */
const WRAPPERS = [
  ['adapters', 'channel', 'meet-browser', 'client.ts'].join(sep),
  ['adapters', 'memory', 'mcp', 'client.ts'].join(sep),
];

const isMcpClientSdk = (specifier: string) =>
  specifier === '@modelcontextprotocol/client' ||
  specifier.startsWith('@modelcontextprotocol/client/') ||
  specifier === '@modelcontextprotocol/sdk' ||
  specifier.startsWith('@modelcontextprotocol/sdk/');

function clientSdkImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isMcpClientSdk(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('MCP client SDK boundary (M5.55)', () => {
  it('one file imports the MCP client SDK', () => {
    expect(clientSdkImporters(appSrc)).toEqual(WRAPPERS);

    const engine = readJson(join(repoRoot, 'packages', 'conversation', 'package.json'));
    const lockfile = readJson(join(repoRoot, 'package-lock.json'));
    expect(engineDependencyFindings(engine, lockfile)).toEqual([]);

    for (const planted of [
      "import { Client } from '@modelcontextprotocol/client';\nexport { Client };\n",
      "import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';\nexport { StdioClientTransport };\n",
      "export const load = () => import('@modelcontextprotocol/sdk');\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-mcp-client-sdk-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'core'));
      writeFileSync(join(dir, 'core', 'planted.ts'), planted);
      expect(clientSdkImporters(dir)).toEqual([join('core', 'planted.ts')]);
    }
  });
});
