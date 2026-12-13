// B3.6: `SystemStore` (the registry of every receptionist) is unreachable from `http/` and
// `adapters/`. A listener or an adapter gets receptionist data only through a function the
// composition root injects. The scan reads source with the TypeScript compiler API; it is lint,
// not a sandbox.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { describeReference, isRelativeSpecifier, reachedReferences, targetOf } from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** The directories that must not reach the registry. */
const GUARDED_DIRS = ['http', 'adapters'];

/** The module that holds `SystemStore`, without its extension. */
const SYSTEM_STORE = join('store', 'system-store');

/** Names that give a handle on the registry, wherever they are imported from. */
const SYSTEM_STORE_NAMES = ['SystemStore', 'openSystemStore'];

function guardedFiles(src: string): string[] {
  return GUARDED_DIRS.flatMap((dir) => listSourceFiles(join(src, dir)));
}

/** What `http/` and `adapters/` name or reach that leads to `SystemStore`. */
function systemStoreFindings(src: string): string[] {
  const findings: string[] = [];
  const roots = guardedFiles(src);

  // Any reference, type-only included, in a guarded file or in a file it reaches through relative imports.
  for (const ref of reachedReferences(src, roots)) {
    const spec = ref.specifier;
    const guarded = ref.chain.length === 1;
    if (guarded && (ref.kind === 'dynamic-import' || ref.kind === 'require' || spec === '<non-literal>')) {
      findings.push(`${describeReference(src, ref)} loads a module dynamically`);
    } else if (isRelativeSpecifier(spec) && relative(src, targetOf(ref.file, spec)) === SYSTEM_STORE) {
      findings.push(`${describeReference(src, ref)} reaches store/system-store`);
    } else if (/(^|\/)store\/system-store(\.[a-z]+)?$/.test(spec) && !isRelativeSpecifier(spec)) {
      findings.push(`${describeReference(src, ref)} names store/system-store`);
    }
  }

  // The names themselves, so a re-export from another module does not slip through.
  for (const file of roots) {
    const sf = parseFile(file);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && SYSTEM_STORE_NAMES.includes(ts.idText(node))) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        findings.push(`${relative(src, file)}:${line} names ${ts.idText(node)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fake application source tree in TMPDIR: a registry module plus the given files. */
function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-store-imports-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  const all: Record<string, string> = {
    'store/system-store.ts': 'export interface SystemStore { close(): void }\nexport const openSystemStore = 1;\n',
    'store/sqlite.ts': 'export interface Store { close(): void }\n',
    'http/operator.ts': 'export const operator = 1;\n',
    'adapters/index.ts': 'export const ADAPTERS = [];\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), contents);
  }
  return src;
}

describe('R0.7 listeners and trust boundary', () => {
  it('http and adapters cannot reach SystemStore', () => {
    expect(systemStoreFindings(appSrc)).toEqual([]);
    // The scan reads the real directories.
    const scanned = guardedFiles(appSrc).map((file) => relative(appSrc, file));
    expect(scanned).toEqual(
      expect.arrayContaining([
        join('http', 'public.ts'),
        join('http', 'operator.ts'),
        join('http', 'listeners.ts'),
        join('http', 'auth.ts'),
        join('http', 'routes', 'status.ts'),
        join('adapters', 'index.ts'),
      ]),
    );
  });

  it.each([
    [
      'http/routes/status.ts',
      "import { openSystemStore } from '../../store/system-store.js';\nexport { openSystemStore };\n",
    ],
    [
      'http/listeners.ts',
      "import type { SystemStore } from '../store/system-store.js';\nexport type S = SystemStore;\n",
    ],
    ['http/public.ts', "export * from '../store/system-store.js';\n"],
    ['http/lazy.ts', "export const load = () => import('../store/system-store.js');\n"],
    ['http/typed.ts', "export type S = import('../store/system-store.js').SystemStore;\n"],
    [
      'adapters/numbers/x/adapter.ts',
      "import type { SystemStore } from '../../../store/system-store.js';\nexport type S = SystemStore;\n",
    ],
    ['adapters/secrets-x.ts', "import * as registry from '../store/system-store.js';\nexport { registry };\n"],
    ['adapters/abs.ts', "import { x } from 'apps/receptionist/src/store/system-store.js';\nexport { x };\n"],
  ])('rejects a planted import of the registry in %s', (path, contents) => {
    const findings = systemStoreFindings(planted({ [path]: contents }));
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join('\n')).toContain(path);
  });

  it('rejects a registry reached through another module, or renamed on the way', () => {
    // http/ imports a helper outside the guarded directories, and the helper imports the registry.
    const indirect = planted({
      'core/registry-access.ts':
        "import { openSystemStore } from '../store/system-store.js';\nexport const open = openSystemStore;\n",
      'http/routes/status.ts': "import { open } from '../../core/registry-access.js';\nexport { open };\n",
    });
    expect(systemStoreFindings(indirect)).toEqual([
      'core/registry-access.ts:1 ../store/system-store.js via http/routes/status.ts reaches store/system-store',
    ]);

    // The name re-exported by a module the scan cannot follow.
    const renamed = planted({
      'adapters/x.ts': "import type { SystemStore } from 'some-package';\nexport type S = SystemStore;\n",
    });
    expect(systemStoreFindings(renamed)).toEqual([
      'adapters/x.ts:1 names SystemStore',
      'adapters/x.ts:2 names SystemStore',
    ]);
  });

  it('accepts http and adapter modules that import elsewhere', () => {
    const src = planted({
      'http/routes/status.ts': "import type { FastifyInstance } from 'fastify';\nexport type A = FastifyInstance;\n",
      'http/listeners.ts': "import { operator } from './operator.js';\nexport { operator };\n",
      // The per-receptionist store port is not the registry.
      'adapters/x.ts': "import type { Store } from '../store/sqlite.js';\nexport type S = Store;\n",
    });
    expect(systemStoreFindings(src)).toEqual([]);
  });
});
