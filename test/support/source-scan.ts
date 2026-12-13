// Static checks for the engine boundary (D22). They parse source with the
// TypeScript compiler API and walk the syntax tree; they are lint, not a
// sandbox: a dependency or a prototype trick can still reach the host.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

export interface Finding {
  file: string;
  line: number;
  rule: string;
  text: string;
}

export interface ModuleReference {
  file: string;
  line: number;
  kind:
    | 'import'
    | 'export'
    | 'import-equals'
    | 'dynamic-import'
    | 'require'
    | 'import-type'
    | 'ambient-module'
    | 'reference';
  specifier: string;
}

/** Module specifiers the engine may import besides relative paths. */
export const ENGINE_ALLOWED_SPECIFIERS: readonly string[] = ['zod', 'node:crypto', 'node:events'];

/** Names the engine must not mention: ambient host access. */
export const ENGINE_BANNED_GLOBALS: readonly string[] = [
  'process',
  'globalThis',
  'fetch',
  'eval',
  'Function',
  'require',
  'WebSocket',
  'XMLHttpRequest',
  // Aliases of the global object found in review: each reaches everything above.
  'global',
  'self',
  'window',
  'Deno',
  'Bun',
];

/** The only entries through which the application may reach the engine. */
export const ENGINE_ENTRIES: readonly string[] = [
  '@cardea/conversation',
  '@cardea/conversation/public',
  '@cardea/conversation/testing',
];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

export function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(path));
    else if (SOURCE_EXTENSIONS.has(extname(entry.name))) out.push(path);
  }
  return out.sort();
}

export function parseFile(file: string): ts.SourceFile {
  const ext = extname(file);
  const kind =
    ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.js' || ext === '.mjs' || ext === '.cjs'
        ? ts.ScriptKind.JS
        : ext === '.jsx'
          ? ts.ScriptKind.JSX
          : ts.ScriptKind.TS;
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
}

function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function literalText(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return node.text;
  return undefined;
}

/** Every module a file names: static, re-export, type-only, dynamic, require, import types and triple-slash references. */
export function collectModuleReferences(sf: ts.SourceFile): ModuleReference[] {
  const refs: ModuleReference[] = [];
  const add = (kind: ModuleReference['kind'], specifier: string, pos: number) =>
    refs.push({ file: sf.fileName, line: lineOf(sf, pos), kind, specifier });

  for (const ref of [...sf.typeReferenceDirectives, ...sf.referencedFiles, ...sf.libReferenceDirectives]) {
    add('reference', `/// <reference ${ref.fileName}>`, ref.pos);
  }

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      add('import', literalText(node.moduleSpecifier) ?? '<non-literal>', node.getStart(sf));
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      add('export', literalText(node.moduleSpecifier) ?? '<non-literal>', node.getStart(sf));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add('import-equals', literalText(node.moduleReference.expression) ?? '<non-literal>', node.getStart(sf));
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add('dynamic-import', literalText(node.arguments[0]) ?? '<non-literal>', node.getStart(sf));
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ts.idText(node.expression) === 'require'
    ) {
      add('require', literalText(node.arguments[0]) ?? '<non-literal>', node.getStart(sf));
    } else if (ts.isImportTypeNode(node)) {
      const arg = ts.isLiteralTypeNode(node.argument) ? literalText(node.argument.literal) : undefined;
      add('import-type', arg ?? '<non-literal>', node.getStart(sf));
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      add('ambient-module', node.name.text, node.getStart(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return refs;
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** B0.4: every specifier in the engine source is relative (and stays inside it), zod, node:crypto or node:events. */
export function engineImportFindings(srcDir: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      const where = { file: relative(srcDir, file), line: ref.line, text: ref.specifier };
      if (ref.kind === 'reference' || ref.kind === 'ambient-module') {
        findings.push({ ...where, rule: `${ref.kind} is not allowed in the engine` });
      } else if (isRelative(ref.specifier)) {
        if (!isInside(srcDir, resolve(dirname(file), ref.specifier))) {
          findings.push({ ...where, rule: 'relative import leaves the engine source' });
        }
      } else if (!ENGINE_ALLOWED_SPECIFIERS.includes(ref.specifier)) {
        findings.push({ ...where, rule: `${ref.kind} of a module outside the engine allowlist` });
      }
    }
  }
  return findings;
}

/** B0.6: no ambient host access by name, no import() expression and no import.meta. */
export function engineAmbientFindings(srcDir: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of listSourceFiles(srcDir)) {
    const sf = parseFile(file);
    const add = (node: ts.Node, rule: string, text: string) =>
      findings.push({ file: relative(srcDir, file), line: lineOf(sf, node.getStart(sf)), rule, text });
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && ENGINE_BANNED_GLOBALS.includes(ts.idText(node))) {
        add(node, 'names a host global', ts.idText(node));
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        // Catches computed access such as x['process'] and {['fetch']: f}.
        if (
          ENGINE_BANNED_GLOBALS.includes(node.text) &&
          !ts.isImportDeclaration(node.parent) &&
          !ts.isExportDeclaration(node.parent)
        ) {
          add(node, 'names a host global in a string', node.text);
        }
      } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
        add(node, 'uses import.meta', node.getText(sf));
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        add(node, 'uses an import( expression', node.getText(sf));
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

/** B0.8: the application reaches the engine only through its two entries, never a deep or relative path. */
export function appEngineEntryFindings(appSrcDir: string, engineDir: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of listSourceFiles(appSrcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      const where = { file: relative(appSrcDir, file), line: ref.line, text: ref.specifier };
      const spec = ref.specifier;
      if (spec.startsWith('@cardea/conversation') && !ENGINE_ENTRIES.includes(spec)) {
        findings.push({ ...where, rule: 'deep import into the engine package' });
      } else if (isRelative(spec) && isInside(engineDir, resolve(dirname(file), spec))) {
        findings.push({ ...where, rule: 'relative path into the engine package' });
      } else if (/(^|\/)packages\/conversation(\/|$)/.test(spec)) {
        findings.push({ ...where, rule: 'path into the engine package' });
      }
    }
  }
  return findings;
}

/** B4.20: types the engine owns; the application imports them from an engine entry and never declares a copy. */
export const ENGINE_SHARED_TYPES: readonly string[] = [
  'DoctorFinding',
  'DoctorContext',
  'WizardStep',
  'WizardField',
  'Answers',
];

/** B4.20: no local declaration of an engine-shared type, and every import of one comes from an engine entry. */
export function sharedTypeCopyFindings(appSrcDir: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of listSourceFiles(appSrcDir)) {
    const sf = parseFile(file);
    const at = (node: ts.Node, text: string, rule: string) =>
      findings.push({ file: relative(appSrcDir, file), line: lineOf(sf, node.getStart(sf)), text, rule });
    const visit = (node: ts.Node): void => {
      if (
        (ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isEnumDeclaration(node)) &&
        node.name &&
        ENGINE_SHARED_TYPES.includes(node.name.text)
      ) {
        at(node, node.name.text, 'local copy of an engine-shared type');
      }
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = literalText(node.moduleSpecifier);
        const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
        if (spec !== undefined && clause && (ts.isNamedImports(clause) || ts.isNamedExports(clause))) {
          for (const element of clause.elements) {
            const name = (element.propertyName ?? element.name).text;
            if (ENGINE_SHARED_TYPES.includes(name) && !ENGINE_ENTRIES.includes(spec)) {
              at(element, `${name} from ${spec}`, 'engine-shared type imported from outside the engine');
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

type Json = Record<string, unknown>;

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundledDependencies',
  'bundleDependencies',
  'peerDependenciesMeta',
  'overrides',
] as const;

/** Package names a dependency field mentions; overrides are walked recursively and `name@range` keys reduced to the name. */
function namesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  if (!value || typeof value !== 'object') return [];
  const names: string[] = [];
  for (const [key, inner] of Object.entries(value)) {
    if (key !== '.') names.push(key.replace(/^(@[^/]+\/[^@]+|[^@]+)@.*$/, '$1'));
    if (inner && typeof inner === 'object') names.push(...namesIn(inner));
  }
  return names;
}

function keysOf(value: unknown): string[] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
}

const ENGINE_LOCK_PATH = 'packages/conversation';

/** B0.7 and B0.15: only zod appears in any dependency field of the engine manifest or its lockfile subtree. */
export function engineDependencyFindings(manifest: Json, lockfile: Json): string[] {
  const findings: string[] = [];
  const checkFields = (where: string, entry: Json) => {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of namesIn(entry[field])) {
        if (name !== 'zod') findings.push(`${where} ${field} names ${name}`);
      }
    }
  };

  checkFields('package.json', manifest);
  for (const field of ['dependencies', 'optionalDependencies'] as const) {
    if (keysOf(manifest[field]).length > 0) findings.push(`package.json ${field} is not empty`);
  }
  const peers = keysOf(manifest.peerDependencies);
  if (peers.length !== 1 || peers[0] !== 'zod')
    findings.push(`package.json peerDependencies is ${JSON.stringify(peers)}, not ["zod"]`);
  if (keysOf(manifest.devDependencies).some((name) => name !== 'zod'))
    findings.push('package.json devDependencies holds more than zod');

  const packages = (lockfile.packages ?? {}) as Record<string, Json>;
  const entry = packages[ENGINE_LOCK_PATH];
  if (!entry) findings.push(`lockfile has no ${ENGINE_LOCK_PATH} entry`);
  else checkFields(`lockfile ${ENGINE_LOCK_PATH}`, entry);
  for (const key of Object.keys(packages)) {
    if (key.startsWith(`${ENGINE_LOCK_PATH}/`) && key !== `${ENGINE_LOCK_PATH}/node_modules/zod`) {
      findings.push(`lockfile subtree lists ${key}`);
    }
  }
  return findings;
}

/** B0.14, B5.20: all three exports carry a types condition first, pointing into dist, and the engine has no engines field. */
export function engineManifestShapeFindings(manifest: Json): string[] {
  const findings: string[] = [];
  const exportsField = (manifest.exports ?? {}) as Record<string, Record<string, unknown>>;
  const keys = Object.keys(exportsField);
  if (keys.join(',') !== '.,./public,./testing')
    findings.push(`exports keys are ${JSON.stringify(keys)}, not [".","./public","./testing"]`);
  for (const key of ['.', './public', './testing']) {
    const conditions = exportsField[key];
    if (!conditions || typeof conditions !== 'object') {
      findings.push(`exports["${key}"] is missing`);
      continue;
    }
    const order = Object.keys(conditions);
    const types = conditions.types;
    const imp = conditions.import;
    if (order[0] !== 'types') findings.push(`exports["${key}"] does not list types first`);
    if (typeof types !== 'string' || !types.startsWith('./dist/') || !types.endsWith('.d.ts')) {
      findings.push(`exports["${key}"].types does not point at a declaration file in dist`);
    }
    if (typeof imp !== 'string' || !imp.startsWith('./dist/') || !imp.endsWith('.js')) {
      findings.push(`exports["${key}"].import does not point at a module in dist`);
    }
  }
  if ('engines' in manifest) findings.push('the engine has an engines field');
  return findings;
}

/** B0.13: the application pins the engine's exact version and no manifest uses the workspace: protocol. */
export function lockstepFindings(engine: Json, app: Json, others: Json[] = []): string[] {
  const findings: string[] = [];
  const pinned = (app.dependencies as Record<string, string> | undefined)?.['@cardea/conversation'];
  if (pinned !== engine.version) {
    findings.push(`application depends on @cardea/conversation ${String(pinned)}, engine is ${String(engine.version)}`);
  }
  for (const manifest of [engine, app, ...others]) {
    for (const field of DEPENDENCY_FIELDS) {
      const value = manifest[field];
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      for (const [name, range] of Object.entries(value)) {
        if (typeof range === 'string' && range.startsWith('workspace:')) {
          findings.push(`${String(manifest.name)} ${field} uses workspace: for ${name}`);
        }
      }
    }
  }
  return findings;
}

export function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}
