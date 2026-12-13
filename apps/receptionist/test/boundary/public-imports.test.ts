import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import {
  collectModuleReferences,
  ENGINE_ENTRIES,
  listSourceFiles,
  parseFile,
} from '../../../../test/support/source-scan.js';
import {
  describeReference,
  inside,
  isRelativeSpecifier,
  reachedReferences,
  targetOf,
} from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineIndex = fileURLToPath(new URL('../../../../packages/conversation/src/index.ts', import.meta.url));

/** The modules the public listener is built from: `src/public/` and any `src/http/public*` file. */
function publicFiles(src: string): string[] {
  const files: string[] = [];
  const publicDir = join(src, 'public');
  if (existsSync(publicDir)) files.push(...listSourceFiles(publicDir));
  const httpDir = join(src, 'http');
  if (existsSync(httpDir)) {
    files.push(
      ...listSourceFiles(httpDir).filter((f) => (relative(httpDir, f).split(sep)[0] ?? '').startsWith('public')),
    );
  }
  return files;
}

/** Imports from the public listener into the operator-only event model (ui-event-model). */
function publicEventImports(src: string): string[] {
  const eventsDir = join(src, 'events');
  const findings: string[] = [];
  for (const file of publicFiles(src)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      const spec = ref.specifier;
      const target = spec.startsWith('.') ? resolve(dirname(file), spec) : spec;
      const rel = relative(eventsDir, target);
      if (
        rel === '' ||
        (!rel.startsWith('..') && !rel.startsWith(sep) && spec.startsWith('.')) ||
        /(^|\/)src\/events(\/|$)/.test(spec)
      ) {
        findings.push(`${relative(src, file)}:${ref.line} ${spec}`);
      }
    }
  }
  return findings;
}

/** Directories of the application the public listener must not reach (B3.5, B6b.5), and the operator event stream (ui-sse-stream). */
const FORBIDDEN_DIRS = [
  'store',
  'adapters',
  'capabilities',
  'operations',
  'control',
  'takeover',
  join('control', 'events-stream'),
];

/** Single modules it must not reach: the capability list, and the composition root that builds the registry and the resolver. */
const FORBIDDEN_MODULES = ['capabilities', join('core', 'main'), join('core', 'adapters')];

/** The engine entry that holds the test adapters; the public listener may not import it at all. */
const ENGINE_MAIN_ENTRY = '@cardea/conversation';

/** Every name the engine entry exports from its `capabilities/` directory: the registry, the resolver, scopes, descriptors. */
function engineCapabilityNames(indexFile = engineIndex): string[] {
  const names: string[] = [];
  for (const statement of parseFile(indexFile).statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!statement.moduleSpecifier.text.startsWith('./capabilities/')) continue;
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      names.push(...statement.exportClause.elements.map((element) => element.name.text));
    } else {
      names.push('*');
    }
  }
  return names;
}

/** Names a file takes from the engine's main entry; `*` for a namespace, default or side-effect import and `export *`. */
function engineNamesIn(file: string): { name: string; line: number }[] {
  const sf = parseFile(file);
  const names: { name: string; line: number }[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === ENGINE_MAIN_ENTRY
    ) {
      const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      if (ts.isImportDeclaration(node) && (node.importClause === undefined || node.importClause.name)) {
        names.push({ name: '*', line: at(node) });
      }
      if (bindings !== undefined && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
        for (const element of bindings.elements) {
          names.push({ name: (element.propertyName ?? element.name).text, line: at(element) });
        }
      } else if (bindings !== undefined || ts.isExportDeclaration(node)) {
        names.push({ name: '*', line: at(node) });
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const literal = node.argument.literal;
      if (ts.isStringLiteral(literal) && literal.text === ENGINE_MAIN_ENTRY) names.push({ name: '*', line: at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

/**
 * B3.5: what the public listener's source imports that it must not. Every specifier in a public file,
 * and in every file it reaches through relative imports, is resolved; one that lands in `store/`,
 * `adapters/`, `capabilities`, or on the registry or the resolver is a finding, type-only or not.
 */
function publicForbiddenImports(src: string, banned: readonly string[] = engineCapabilityNames()): string[] {
  const findings: string[] = [];
  const checkedForNames = new Set<string>();
  for (const ref of reachedReferences(src, publicFiles(src))) {
    const spec = ref.specifier;
    const where = describeReference(src, ref);
    if (ref.kind === 'dynamic-import' || ref.kind === 'require' || spec === '<non-literal>') {
      findings.push(`${where} loads a module dynamically`);
    } else if (isRelativeSpecifier(spec)) {
      const target = targetOf(ref.file, spec);
      const dir = FORBIDDEN_DIRS.find((name) => inside(join(src, name), target));
      const module = FORBIDDEN_MODULES.find((name) => relative(src, target) === name);
      if (dir !== undefined) findings.push(`${where} (${dir}/)`);
      else if (module !== undefined) findings.push(`${where} (${module})`);
      else if (!inside(src, target)) findings.push(`${where} leaves the application source`);
    } else if (spec === ENGINE_MAIN_ENTRY) {
      if (checkedForNames.has(ref.file)) continue;
      checkedForNames.add(ref.file);
      for (const { name, line } of engineNamesIn(ref.file)) {
        const at = where.replace(/:\d+ /, `:${line} `);
        if (name === '*') findings.push(`${at} imports the whole engine entry`);
        else if (banned.includes(name)) findings.push(`${at} imports ${name} (capability, registry or resolver)`);
      }
    } else if (ENGINE_ENTRIES.includes(spec) || spec.startsWith(`${ENGINE_MAIN_ENTRY}/`)) {
      findings.push(`${where} imports an engine path other than the main entry`);
    } else if (
      /(^|\/)(packages\/conversation|src\/(store|adapters|capabilities|operations|control))(\/|\.|$)/.test(spec)
    ) {
      findings.push(`${where} names a forbidden path`);
    }
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(path: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-public-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(join(src, 'events'), { recursive: true });
  mkdirSync(dirname(join(src, path)), { recursive: true });
  writeFileSync(join(src, 'events', 'index.ts'), 'export const x = 1;\n');
  writeFileSync(join(src, path), contents);
  return src;
}

describe('public listener imports', () => {
  it('public module imports nothing from the event model', () => {
    expect(publicEventImports(appSrc)).toEqual([]);
  });

  it.each([
    ['public/mount.ts', "import { createEventBus } from '../events/index.js';\n"],
    ['public/routes/hook.ts', "export * from '../../events/bus.js';\n"],
    ['http/public.ts', "import type { ConversationEvent } from '../events/types.js';\n"],
    ['public/lazy.ts', "export const load = () => import('../events/journal.js');\n"],
  ])('rejects a planted import of src/events in %s', (path, contents) => {
    expect(publicEventImports(planted(path, contents))).toHaveLength(1);
  });

  it('accepts a public module that imports elsewhere', () => {
    const src = planted('public/mount.ts', "import { parseRouteId } from './route-id.js';\nimport { z } from 'zod';\n");
    expect(publicEventImports(src)).toEqual([]);
  });
});

/** A fake application source tree in TMPDIR: the modules the public listener must not reach, plus the given files. */
function plantedTree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-public-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  const all: Record<string, string> = {
    'store/sqlite.ts': 'export interface Store { close(): void }\n',
    'store/system-store.ts': 'export const openSystemStore = 1;\n',
    'adapters/index.ts': 'export const ADAPTERS = [];\n',
    'capabilities.ts': 'export const CAPABILITY_IDS = [];\n',
    'core/main.ts': "import { ADAPTERS } from '../adapters/index.js';\nexport const mechanism = ADAPTERS;\n",
    'core/listen-config.ts': 'export const DEFAULT_PORT = 8752;\n',
    'http/helper.ts': 'export const helper = 1;\n',
    'operations/index.ts': 'export const operations = [];\n',
    'control/guards.ts': 'export const registerGuards = 1;\n',
    'control/api/plugin.ts': 'export const createApiPlugin = 1;\n',
    'control/mcp/server.ts': 'export const createMcpServer = 1;\n',
    'control/mcp/http.ts': 'export const createMcpHttpPlugin = 1;\n',
    'control/events-stream/index.ts': 'export const registerEventsStreamRoute = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), contents);
  }
  return src;
}

describe('R0.7 listeners and trust boundary', () => {
  it('public listener imports nothing it must not', () => {
    expect(publicForbiddenImports(appSrc)).toEqual([]);
    // The scan reads the real public listener.
    expect(publicFiles(appSrc).map((file) => relative(appSrc, file))).toContain(join('http', 'public.ts'));
  });

  it('public module still sees no adapters', () => {
    // S1.75: the mount, the bindings and everything they reach import no store, registry, capability,
    // resolver or adapter module; the composition root injects what they need.
    const scanned = publicFiles(appSrc).map((file) => relative(appSrc, file));
    for (const file of ['binding.ts', 'mount.ts', 'rate-limit.ts', 'route-grammar.ts', 'route-id.ts']) {
      expect(scanned).toContain(join('public', file));
    }
    expect(publicForbiddenImports(appSrc)).toEqual([]);
    expect(publicEventImports(appSrc)).toEqual([]);

    // The scan follows what the public files import, so the handler contract they share with adapters is covered.
    const reached = new Set(reachedReferences(appSrc, publicFiles(appSrc)).map((ref) => relative(appSrc, ref.file)));
    expect(
      [...reached].filter((file) => /^(store|adapters|capabilities|core|operations|cli|control)\b/.test(file)),
    ).toEqual([]);
    // What the public files take from the engine is the route grammar and nothing else.
    const engineNames = publicFiles(appSrc).flatMap((file) => engineNamesIn(file).map(({ name }) => name));
    expect(new Set(engineNames)).toEqual(
      new Set(['MAX_ROUTE_TEMPLATES', 'ROUTE_SUFFIX_GRAMMAR', 'RouteTemplateShape', 'routesViolation']),
    );

    // The composition root is the only module that builds the mount.
    const builders = listSourceFiles(appSrc).filter((file) =>
      collectModuleReferences(parseFile(file)).some(
        (ref) =>
          isRelativeSpecifier(ref.specifier) &&
          relative(appSrc, targetOf(file, ref.specifier)) === join('public', 'mount'),
      ),
    );
    expect(builders.map((file) => relative(appSrc, file))).toEqual([join('core', 'main.ts')]);

    // Nothing of the mount is on the operator listener: every route in the operator snapshot
    // belongs to the operator API, event stream or health probe, never /public/*, /_cardea/* or /webhooks/*.
    const snapshot = JSON.parse(
      readFileSync(new URL('../http/operator-routes.snapshot.json', import.meta.url), 'utf8'),
    ) as { method: string; url: string }[];
    expect(snapshot.length).toBeGreaterThan(0);
    expect(snapshot.filter((r) => /^\/(public|_cardea|webhooks)(\/|$)/.test(r.url))).toEqual([]);
  });

  it('public module cannot import operations, control or mcp', () => {
    expect(publicForbiddenImports(appSrc)).toEqual([]);
    expect(publicFiles(appSrc).map((file) => relative(appSrc, file))).toContain(join('http', 'public.ts'));

    const cases: [string, Record<string, string>, string][] = [
      [
        'operations registry',
        { 'http/public.ts': "import { operations } from '../operations/index.js';\nexport { operations };\n" },
        'http/public.ts',
      ],
      [
        'control guards',
        { 'http/public.ts': "import { registerGuards } from '../control/guards.js';\nexport { registerGuards };\n" },
        'http/public.ts',
      ],
      [
        'API plugin',
        {
          'http/public.ts':
            "import { createApiPlugin } from '../control/api/plugin.js';\nexport { createApiPlugin };\n",
        },
        'http/public.ts',
      ],
      [
        'MCP server',
        {
          'http/public.ts':
            "import { createMcpServer } from '../control/mcp/server.js';\nexport { createMcpServer };\n",
        },
        'http/public.ts',
      ],
      [
        'MCP HTTP plugin',
        {
          'http/public.ts':
            "import { createMcpHttpPlugin } from '../control/mcp/http.js';\nexport { createMcpHttpPlugin };\n",
        },
        'http/public.ts',
      ],
      [
        'transitive operations import',
        {
          'http/public.ts': "import { helper } from './helper.js';\nexport { helper };\n",
          'http/helper.ts': "import { operations } from '../operations/index.js';\nexport const helper = operations;\n",
        },
        'http/public.ts',
      ],
      [
        'transitive MCP import',
        {
          'http/public.ts': "import { helper } from './helper.js';\nexport { helper };\n",
          'http/helper.ts':
            "import { createMcpServer } from '../control/mcp/server.js';\nexport const helper = createMcpServer;\n",
        },
        'http/public.ts',
      ],
    ];
    for (const [label, files, expectedInFinding] of cases) {
      const findings = publicForbiddenImports(plantedTree(files));
      expect(findings.length, label).toBeGreaterThan(0);
      expect(findings.join('\n'), label).toContain(expectedInFinding);
    }
  });

  it.each([
    [
      'store, a value',
      'http/public.ts',
      "import { openSystemStore } from '../store/system-store.js';\nexport { openSystemStore };\n",
    ],
    ['store, a type', 'http/public.ts', "import type { Store } from '../store/sqlite.js';\nexport type S = Store;\n"],
    ['store, a re-export', 'public/mount.ts', "export * from '../store/sqlite.js';\n"],
    ['store, an import type', 'public/mount.ts', "export type S = import('../store/sqlite.js').Store;\n"],
    ['store, loaded lazily', 'http/public.ts', "export const load = () => import('../store/sqlite.js');\n"],
    ['an adapter', 'http/public.ts', "import { ADAPTERS } from '../adapters/index.js';\nexport { ADAPTERS };\n"],
    [
      'an adapter, from a route file',
      'public/routes/hook.ts',
      "import type { A } from '../../adapters/numbers/twilio/adapter.js';\nexport type B = A;\n",
    ],
    [
      'the operator event stream',
      'http/public.ts',
      "import { registerEventsStreamRoute } from '../control/events-stream/index.js';\nexport { registerEventsStreamRoute };\n",
    ],
    [
      'the operator event stream, through a route file',
      'public/routes/hook.ts',
      "import type { EventStreams } from '../../control/events-stream/stream.js';\nexport type E = EventStreams;\n",
    ],
    [
      'a path outside the application',
      'http/public.ts',
      "import { x } from '../../../../packages/conversation/src/capabilities/registry.js';\nexport { x };\n",
    ],
    [
      'a path spelled from the repository root',
      'http/public.ts',
      "import { x } from 'apps/receptionist/src/store/sqlite.js';\nexport { x };\n",
    ],
  ])('rejects a planted import of %s', (_what, path, contents) => {
    const findings = publicForbiddenImports(plantedTree({ [path]: contents }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(path);
  });

  it('rejects a forbidden module reached through another file', () => {
    const src = plantedTree({
      'http/public.ts': "import { helper } from './helper.js';\nexport { helper };\n",
      'http/helper.ts': "import { read } from '../core/reader.js';\nexport const helper = read;\n",
      'core/reader.ts': "import type { Store } from '../store/sqlite.js';\nexport const read = (s: Store) => s;\n",
    });
    expect(publicForbiddenImports(src)).toEqual(['core/reader.ts:1 ../store/sqlite.js via http/public.ts (store/)']);
  });

  it('public module cannot import capabilities or the registry', () => {
    const banned = engineCapabilityNames();
    // The list comes from the engine entry itself, so a new capability export is covered when it is added.
    expect(banned).toEqual(
      expect.arrayContaining([
        'createRegistry',
        'Registry',
        'createResolver',
        'Resolver',
        'createScope',
        'AdapterDescriptor',
      ]),
    );
    expect(banned).not.toContain('*');

    const cases: [string, string][] = [
      ['http/public.ts', "import { CAPABILITY_IDS } from '../capabilities.js';\nexport { CAPABILITY_IDS };\n"],
      ['public/mount.ts', "import type { CapabilityId } from '../capabilities.js';\nexport type C = CapabilityId;\n"],
      ['http/public.ts', "import { createRegistry } from '@cardea/conversation';\nexport { createRegistry };\n"],
      ['http/public.ts', "import type { Registry } from '@cardea/conversation';\nexport type R = Registry;\n"],
      ['http/public.ts', "import { createResolver as make } from '@cardea/conversation';\nexport { make };\n"],
      ['http/public.ts', "import type { Resolver } from '@cardea/conversation';\nexport type R = Resolver;\n"],
      ['public/mount.ts', "export { createScope } from '@cardea/conversation';\n"],
      [
        'public/mount.ts',
        "import type { AdapterDescriptor } from '@cardea/conversation';\nexport type A = AdapterDescriptor;\n",
      ],
      ['http/public.ts', "import * as engine from '@cardea/conversation';\nexport { engine };\n"],
      ['http/public.ts', "export * from '@cardea/conversation';\n"],
      ['http/public.ts', "export type R = import('@cardea/conversation').Registry;\n"],
      ['http/public.ts', "import { testAdapters } from '@cardea/conversation/testing';\nexport { testAdapters };\n"],
      ['http/public.ts', "import { x } from '@cardea/conversation/dist/capabilities/registry.js';\nexport { x };\n"],
      // The composition root is where the registry and the resolver are built.
      ['http/public.ts', "import { mechanism } from '../core/main.js';\nexport { mechanism };\n"],
    ];
    for (const [path, contents] of cases) {
      const findings = publicForbiddenImports(plantedTree({ [path]: contents }));
      expect(findings.length, contents).toBeGreaterThan(0);
      expect(findings.join('\n'), contents).toContain(path);
    }
  });

  it('accepts a public module that imports what it may', () => {
    const src = plantedTree({
      'http/public.ts':
        "import Fastify from 'fastify';\nimport { Secret } from '@cardea/conversation';\nimport { helper } from './helper.js';\nimport { DEFAULT_PORT } from '../core/listen-config.js';\nexport { DEFAULT_PORT, Fastify, helper, Secret };\n",
    });
    expect(publicForbiddenImports(src)).toEqual([]);
  });
});
