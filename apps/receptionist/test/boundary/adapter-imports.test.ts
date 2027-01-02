// B4.12: adapters are isolated from the core, and the composition root is the only module that
// builds the registry and the resolver. The scans read the source with the TypeScript compiler API;
// they are lint, not a sandbox.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  ENGINE_ENTRIES,
  listSourceFiles,
  parseFile,
} from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** Directories of the application an adapter must not import from. */
const CORE_DIRS = ['core', 'http', 'cli', 'home', 'store'];

/** The one module under `store/` an adapter may name, and only as a type: the storage port. */
const STORAGE_PORT = join('store', 'storage-port');

/**
 * Imports that predate this check, each with its reason. `secrets.local` writes `secrets.env` and
 * must create it with the home's private mode, which only `home/guards` gives, and on Windows check
 * who may open it, which only `home/access` does.
 */
const EXCEPTIONS: readonly { file: string; target: string; reason: string }[] = [
  {
    file: join('adapters', 'secrets-local.ts'),
    target: join('home', 'guards'),
    reason: 'opens its temp file with mode 0600 through openPrivate',
  },
  {
    file: join('adapters', 'secrets-local.ts'),
    target: join('home', 'access'),
    reason:
      'on Windows checks secrets.env by its access list and refuses links where O_NOFOLLOW is missing (PANT-3727)',
  },
  {
    file: join('adapters', 'secrets-portunus.ts'),
    target: join('home', 'guards'),
    reason: 'makes the 0700 directory Portunus writes each value into through mkdirPrivate (PANT-5009)',
  },
  {
    file: join('adapters', 'secrets-portunus.ts'),
    target: join('home', 'access'),
    reason: 'passes the access host on to the same private-file checks as secrets.local (PANT-5009)',
  },
];

/** Names of the engine entry that only the composition root may use. */
const BUILDERS = ['createRegistry', 'createResolver'];
const MECHANISM_NAMES = [...BUILDERS, 'Registry', 'Resolver', 'ResolverOptions', 'ResolverChoice', 'ResolveResult'];

/** The one module that may build the registry and the resolver. */
const COMPOSITION_ROOT = join('core', 'main.ts');

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const withoutExtension = (path: string) => path.slice(0, path.length - extname(path).length);

/** True when every import or export of `specifier` in the file is type-only. */
function typeOnly(sf: ts.SourceFile, specifier: string): boolean {
  let all = true;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.moduleSpecifier.text === specifier && node.importClause?.isTypeOnly !== true) all = false;
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.moduleSpecifier.text === specifier && !node.isTypeOnly) all = false;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      all = false;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return all;
}

/** Names a file takes from an engine entry; `*` for a namespace import or `export *`. */
function engineNames(sf: ts.SourceFile): { name: string; line: number }[] {
  const names: { name: string; line: number }[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      ENGINE_ENTRIES.includes(node.moduleSpecifier.text)
    ) {
      const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      if (ts.isImportDeclaration(node) && node.importClause?.name) names.push({ name: '*', line: at(node) });
      if (bindings === undefined) {
        if (ts.isExportDeclaration(node)) names.push({ name: '*', line: at(node) });
      } else if (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) {
        for (const element of bindings.elements) {
          names.push({ name: (element.propertyName ?? element.name).text, line: at(element) });
        }
      } else {
        names.push({ name: '*', line: at(node) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

/** B4.12, first half: what a file under `adapters/` imports that it must not. */
function adapterImportFindings(src: string, exceptions = EXCEPTIONS): string[] {
  const findings: string[] = [];
  const adaptersDir = join(src, 'adapters');
  for (const file of listSourceFiles(adaptersDir)) {
    const sf = parseFile(file);
    const rel = relative(src, file);
    for (const ref of collectModuleReferences(sf)) {
      const spec = ref.specifier;
      if (ref.kind === 'dynamic-import' || ref.kind === 'require' || spec === '<non-literal>') {
        findings.push(`${rel}:${ref.line} loads ${spec} dynamically`);
        continue;
      }
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const target = resolve(dirname(file), spec);
      const dir = CORE_DIRS.find((name) => inside(join(src, name), target));
      if (dir === undefined) continue;
      const bare = relative(src, withoutExtension(target));
      if (bare === STORAGE_PORT && typeOnly(sf, spec)) continue;
      if (exceptions.some((e) => e.file === rel && e.target === bare)) continue;
      findings.push(`${rel}:${ref.line} imports ${spec} (${dir}/)`);
    }
    for (const { name, line } of engineNames(sf)) {
      if (name === '*') findings.push(`${rel}:${line} imports the whole engine entry`);
      else if (MECHANISM_NAMES.includes(name)) findings.push(`${rel}:${line} imports ${name} (registry or resolver)`);
    }
  }
  return findings;
}

/** B4.12, second half: every mention of a builder outside the composition root, by name or as a string. */
function builderFindings(src: string): string[] {
  const findings: string[] = [];
  for (const file of listSourceFiles(src)) {
    const rel = relative(src, file);
    if (rel === COMPOSITION_ROOT) continue;
    const sf = parseFile(file);
    const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && BUILDERS.includes(ts.idText(node))) {
        findings.push(`${rel}:${at(node)} names ${ts.idText(node)}`);
      } else if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        BUILDERS.includes(node.text)
      ) {
        findings.push(`${rel}:${at(node)} names ${node.text} in a string`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

/** How often the composition root calls each builder. */
function builderCalls(src: string): Record<string, number> {
  const sf = parseFile(join(src, COMPOSITION_ROOT));
  const calls: Record<string, number> = Object.fromEntries(BUILDERS.map((name) => [name, 0]));
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && BUILDERS.includes(node.expression.text)) {
      calls[node.expression.text] = (calls[node.expression.text] ?? 0) + 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fake application source tree in TMPDIR holding the given files. */
function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-adapter-imports-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(join(src, 'adapters'), { recursive: true });
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), contents);
  }
  return src;
}

describe('adapter isolation (B4.12)', () => {
  it('adapters cannot import the core', () => {
    expect(adapterImportFindings(appSrc)).toEqual([]);
    // The scan reads real adapters, and each written exception still names an import that exists.
    expect(listSourceFiles(join(appSrc, 'adapters')).length).toBeGreaterThan(5);
    const unexcepted = adapterImportFindings(appSrc, []);
    expect(unexcepted).toHaveLength(EXCEPTIONS.length);
    for (const exception of EXCEPTIONS) {
      expect(exception.reason).not.toBe('');
      const target = `../${exception.target.split(sep).join('/')}.js`;
      expect(
        unexcepted.filter((f) => f.startsWith(`${exception.file}:`) && f.includes(` imports ${target} `)),
        `${exception.file} -> ${exception.target}`,
      ).toHaveLength(1);
    }
  });

  it.each([
    ['core', "import { scopeFor } from '../core/scopes.js';\nexport { scopeFor };\n"],
    ['core', "import type { AdapterMechanism } from '../core/main.js';\nexport type M = AdapterMechanism;\n"],
    ['http', "export * from '../http/operator.js';\n"],
    ['cli', "import { formatOutput } from '../cli/output.js';\nexport { formatOutput };\n"],
    ['home', "import { resolveHome } from '../home/resolve.js';\nexport { resolveHome };\n"],
    ['store', "import { openStore } from '../store/sqlite.js';\nexport { openStore };\n"],
    ['store', "import type { Store } from '../store/sqlite.js';\nexport type S = Store;\n"],
    ['store', "import { open } from '../store/storage-port.js';\nexport { open };\n"],
    ['core', "import type { X } from '../../core/doctor.js';\nexport type Y = X;\n", 'adapters/deep/nested.ts'],
  ])('fails on a planted adapter import of %s/: %s', (dir, contents, path = 'adapters/planted.ts') => {
    const findings = adapterImportFindings(planted({ [path]: contents }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(`(${dir}/)`);
  });

  it.each([
    "import { createRegistry } from '@cardea/conversation';\nexport const r = createRegistry;\n",
    "import { createResolver as make } from '@cardea/conversation';\nexport const r = make;\n",
    "import type { Resolver } from '@cardea/conversation';\nexport type R = Resolver;\n",
    "import type { Registry } from '@cardea/conversation';\nexport type R = Registry;\n",
    "import * as engine from '@cardea/conversation';\nexport const e = engine;\n",
    "export * from '@cardea/conversation';\n",
    "export const load = () => import('@cardea/conversation');\n",
  ])('fails on a planted adapter import of the registry or resolver: %s', (contents) => {
    expect(adapterImportFindings(planted({ 'adapters/planted.ts': contents }))).not.toEqual([]);
  });

  it('accepts what an adapter may import', () => {
    const src = planted({
      'adapters/planted.ts': [
        "import type { AdapterDescriptor, Scope } from '@cardea/conversation';",
        "import { z } from 'zod';",
        "import { readFileSync } from 'node:fs';",
        "import type { NumbersAdapter } from '../contracts/numbers.js';",
        "import type { StoragePort } from '../store/storage-port.js';",
        "import { helper } from './helper.js';",
        'export type T = [AdapterDescriptor<string>, Scope, NumbersAdapter, StoragePort, typeof z, typeof readFileSync, typeof helper];',
        '',
      ].join('\n'),
    });
    expect(adapterImportFindings(src)).toEqual([]);
  });

  it('only the composition root builds the registry and resolver', () => {
    expect(builderFindings(appSrc)).toEqual([]);
    // It builds each exactly once.
    expect(builderCalls(appSrc)).toEqual({ createRegistry: 1, createResolver: 1 });
  });

  it.each([
    [
      'core/second.ts',
      "import { createRegistry } from '@cardea/conversation';\nexport const r = createRegistry({ capabilities: [], adapters: [] });\n",
    ],
    [
      'operations/ops/sneaky.ts',
      "import { createResolver as make } from '@cardea/conversation';\nexport const r = make;\n",
    ],
    ['adapters/own.ts', "import * as engine from '@cardea/conversation';\nexport const r = engine.createRegistry;\n"],
    [
      'http/routes/x.ts',
      "import * as engine from '@cardea/conversation';\nexport const r = engine['createResolver'];\n",
    ],
    ['cli/x.ts', "export { createRegistry } from '@cardea/conversation';\n"],
  ])('fails on a planted second builder in %s', (path, contents) => {
    const src = planted({ 'core/main.ts': "export const root = 'composition root';\n", [path]: contents });
    expect(builderFindings(src)).not.toEqual([]);
  });

  it('accepts the composition root itself', () => {
    const src = planted({
      'core/main.ts':
        "import { createRegistry, createResolver } from '@cardea/conversation';\nexport const built = [createRegistry, createResolver];\n",
    });
    expect(builderFindings(src)).toEqual([]);
  });
});
