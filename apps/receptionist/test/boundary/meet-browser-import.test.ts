// J3.99: the client the browser joiner talks to its bot with is a pinned runtime dependency, and the
// application imports it in two adapters only: each wraps it in one file of its own.
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile, readJson } from '../../../../test/support/source-scan.js';

const src = fileURLToPath(new URL('../../src', import.meta.url));
const CLIENT = '@modelcontextprotocol/client';
const HERE = ['adapters', 'channel', 'meet-browser'].join(sep);

const refs = (file: string) => collectModuleReferences(parseFile(file)).map(({ specifier }) => specifier);

describe('the meeting bot behind its adapter (J3.99)', () => {
  it('the client stays behind the adapter', () => {
    const manifest = readJson(fileURLToPath(new URL('../../package.json', import.meta.url))) as {
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(manifest.dependencies[CLIENT]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.devDependencies?.[CLIENT]).toBeUndefined();

    const files = listSourceFiles(src).map((file) => ({ file: relative(src, file), uses: refs(file) }));
    const importers = files.filter(({ uses }) => uses.some((name) => name.startsWith(CLIENT))).map(({ file }) => file);
    // The other one is the memory adapter's own wrapper (M5.55).
    expect(importers.sort()).toEqual([`${HERE}${sep}client.ts`, ['adapters', 'memory', 'mcp', 'client.ts'].join(sep)]);

    // Only the browser adapter controls Chrome.
    expect(manifest.dependencies['playwright-core']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(files.filter(({ uses, file }) => uses.includes('playwright-core') && !file.startsWith(HERE + sep))).toEqual(
      [],
    );
    const packages = new Set(
      files
        .filter(({ file }) => file.startsWith(`${HERE}${sep}`))
        .flatMap(({ uses }) => uses.filter((u) => !u.startsWith('.'))),
    );
    expect([...packages].sort()).toEqual([
      '@cardea/conversation',
      CLIENT,
      'node:child_process',
      // The pinned Chrome package is hashed before it is unpacked (install.ts, D257).
      'node:crypto',
      'node:fs',
      'node:fs/promises',
      'node:net',
      'node:os',
      'node:path',
      'node:stream/promises',
      'node:util',
      'playwright-core',
      'zod',
    ]);
    // And nobody but the adapter list reaches into it.
    const inside = files.filter(
      ({ file, uses }) => !file.startsWith(HERE) && uses.some((name) => name.includes('/meet-browser/')),
    );
    expect(inside.map(({ file }) => file)).toEqual([['adapters', 'index.ts'].join(sep)]);
  });
});
