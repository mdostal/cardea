// S23.42 (s23-export, PANT-3500, docs/plan.md section 5.1 of cardea-s23-improve-for-others): Cardea sends nothing
// itself. The export path (`share/export.ts`, `operations/ops/share-export.ts` and every module they import at run
// time) reaches no HTTP, socket or fetch client and calls no `fetch`, and the share modules name no credential. Type-only
// imports are left out: they are erased before the code runs. Like the other boundary tests it reads syntax; it is
// lint, not a sandbox.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { inside, isRelativeSpecifier, sourceFileOf } from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const ROOTS = ['share/export.ts', 'operations/ops/share-export.ts'];

/** Modules that open a connection. */
const NETWORK = [
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dgram',
  'dns',
  'undici',
  'axios',
  'node-fetch',
  'got',
  'ws',
  'ai',
  '@octokit',
];
const isNetwork = (specifier: string) =>
  NETWORK.some((name) => {
    const bare = specifier.replace(/^node:/, '');
    return bare === name || bare.startsWith(`${name}/`);
  });

/** Calls and globals that reach the network without an import. */
const NETWORK_GLOBALS = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/;

/** Words that would mean a share module holds a GitHub credential. */
const CREDENTIAL = /GITHUB_TOKEN|GH_TOKEN|\bAuthorization\b|\bBearer\b|readSecret|\boauth\b/i;

/** The run-time module specifiers of a file: `import type`, `export type` and all-type named imports are left out. */
function runtimeSpecifiers(file: string): { specifier: string; line: number }[] {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: { specifier: string; line: number }[] = [];
  const add = (node: ts.Node, specifier: ts.Expression | undefined) => {
    if (specifier !== undefined && ts.isStringLiteral(specifier))
      out.push({ specifier: specifier.text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const allTypes =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            named !== undefined &&
            ts.isNamedImports(named) &&
            named.elements.length > 0 &&
            named.elements.every((e) => e.isTypeOnly)));
      if (!allTypes) add(node, node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node, node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      add(node, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Every file the roots reach at run time, and every outside module they name, with where. */
function reached(src: string, roots: readonly string[]) {
  const files = new Set<string>();
  const outside: string[] = [];
  const queue = roots.map((root) => join(src, root));
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const { specifier, line } of runtimeSpecifiers(file)) {
      if (!isRelativeSpecifier(specifier)) {
        outside.push(`${relative(src, file)}:${line} ${specifier}`);
        continue;
      }
      const target = sourceFileOf(file, specifier);
      if (target !== undefined && inside(src, target) && /\.(?:ts|mts|tsx|mjs)$/.test(target)) queue.push(target);
    }
  }
  return { files: [...files], outside };
}

function findings(src: string, roots: readonly string[]): string[] {
  const { files, outside } = reached(src, roots);
  return [
    ...outside.filter((ref) => isNetwork(ref.split(' ')[1] as string)).map((ref) => `${ref} opens a connection`),
    ...files
      .filter((file) => NETWORK_GLOBALS.test(readFileSync(file, 'utf8')))
      .map((file) => `${relative(src, file)} reaches the network without an import`),
  ];
}

const listTs = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listTs(path);
    return /\.(?:ts|mts)$/.test(name) ? [path] : [];
  });

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-share-export-imports-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/share/export.ts': "import { join } from 'node:path';\nexport const x = join('a');\n",
    'src/operations/ops/share-export.ts': "import { x } from '../../share/export.js';\nexport const y = x;\n",
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return join(dir, 'src');
}

describe('S23.42 the export path sends nothing', () => {
  it('reaches no HTTP, socket or fetch client and calls no fetch', () => {
    expect(findings(appSrc, ROOTS)).toEqual([]);
    // The scan reads the real files and follows their imports.
    for (const root of ROOTS) expect(existsSync(join(appSrc, root)), root).toBe(true);
    const { files } = reached(appSrc, ROOTS);
    expect(files.map((f) => relative(appSrc, f))).toEqual(
      expect.arrayContaining(['share/store.ts', 'share/lesson-check.ts', 'share/install-index.ts']),
    );
  });

  it('the share modules and the export operation name no credential', () => {
    const files = [...listTs(join(appSrc, 'share')), join(appSrc, ROOTS[1] as string)];
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((file) => CREDENTIAL.test(readFileSync(file, 'utf8'))).map((f) => relative(appSrc, f))).toEqual(
      [],
    );
  });

  it('rejects an HTTP client reached through another module', () => {
    const src = planted({
      'src/share/export.ts': "import { post } from '../net/post.js';\nexport const x = post;\n",
      'src/net/post.ts': "import { request } from 'node:https';\nexport const post = request;\n",
    });
    expect(findings(src, ROOTS)).toEqual(['net/post.ts:1 node:https opens a connection']);
  });

  it('rejects a fetch call and a dynamic import of a client', () => {
    const src = planted({
      'src/operations/ops/share-export.ts':
        "export const send = (u: string) => fetch(u);\nexport const load = () => import('undici');\n",
    });
    expect(findings(src, ROOTS)).toEqual([
      'operations/ops/share-export.ts:2 undici opens a connection',
      'operations/ops/share-export.ts reaches the network without an import',
    ]);
  });

  it('leaves out a type-only import, which is erased before the code runs', () => {
    const src = planted({
      'src/share/export.ts':
        "import type { Agent } from 'node:https';\nimport { type Server } from 'node:http';\nexport type A = Agent | Server;\n",
    });
    expect(findings(src, ROOTS)).toEqual([]);
  });
});
