// B5.20: the public knowledge shape and its reader come from the optional
// `@cardea/conversation/public` entry; the root entry neither names nor loads them.
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseFile, readJson } from '../../../test/support/source-scan.js';
import * as root from '../src/index.js';
import * as publicEntry from '../src/public.js';

const engineDir = fileURLToPath(new URL('..', import.meta.url));
const engineSrc = join(engineDir, 'src');

/** Every name an entry file exports, types included. */
function exportedNames(file: string): string[] {
  const names: string[] = [];
  for (const node of parseFile(file).statements) {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) names.push(element.name.text);
    }
  }
  return names.sort();
}

/**
 * The source files an entry loads at run time: every relative import or re-export that is not
 * `import type` or `export type` as a whole (with `verbatimModuleSyntax`, any other form stays in
 * the built module), followed to the end.
 */
function runtimeGraph(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const node of parseFile(file).statements) {
      const typeOnly =
        (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
        (ts.isExportDeclaration(node) && node.isTypeOnly);
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || typeOnly) continue;
      const specifier = node.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) continue;
      const target = resolve(dirname(file), specifier.text.replace(/\.js$/, '.ts'));
      expect(existsSync(target), `${specifier.text} from ${relative(engineSrc, file)}`).toBe(true);
      visit(target);
    }
  };
  visit(entry);
  return [...seen].map((file) => relative(engineSrc, file)).sort();
}

const PUBLIC_ONLY = ['PublicEntry', 'PublicEntrySchema', 'PublicKnowledgeReader', 'guardedPublicReader'];

describe('B5.20 engine entries', () => {
  it('public entry and reader are an optional subpath', () => {
    // The public entry exports them.
    const fromPublic = exportedNames(join(engineSrc, 'public.ts'));
    expect(fromPublic).toEqual(
      expect.arrayContaining([
        'MEMORY_BUILTIN_ID',
        'PublicEntry',
        'PublicEntrySchema',
        'PublicKnowledgeReader',
        'createBuiltinMemory',
        'guardedPublicReader',
        'memoryBuiltin',
      ]),
    );
    expect(Object.keys(publicEntry)).toEqual(
      expect.arrayContaining([
        'MEMORY_BUILTIN_ID',
        'PublicEntrySchema',
        'createBuiltinMemory',
        'guardedPublicReader',
        'memoryBuiltin',
      ]),
    );
    expect(
      publicEntry.PublicEntrySchema.safeParse({
        id: 'faq-hours',
        kind: 'faq',
        title: 'Opening hours',
        body: 'Open on weekdays.',
        updated_at: '2026-01-15',
      }).success,
    ).toBe(true);

    // The root entry does not: not by name, as a value or as a type.
    const fromRoot = exportedNames(join(engineSrc, 'index.ts'));
    for (const name of [...PUBLIC_ONLY, 'memoryBuiltin', 'createBuiltinMemory']) {
      expect(fromRoot, name).not.toContain(name);
      expect(Object.keys(root), name).not.toContain(name);
    }
    // The memory contract itself is part of the root entry.
    expect(fromRoot).toEqual(expect.arrayContaining(['MemoryCapability', 'MemoryRefusedError', 'mayHoldPrivate']));

    // A consumer of the root entry alone loads none of the modules that hold them.
    const rootGraph = runtimeGraph(join(engineSrc, 'index.ts'));
    expect(rootGraph).toContain(join('memory', 'contract.ts'));
    for (const file of [
      'public.ts',
      join('memory', 'public-entry.ts'),
      join('memory', 'builtin.ts'),
      join('memory', 'public-reader.ts'),
    ]) {
      expect(rootGraph, file).not.toContain(file);
    }
    expect(rootGraph.filter((file) => file.startsWith('testing'))).toEqual([]);
    const publicGraph = runtimeGraph(join(engineSrc, 'public.ts'));
    expect(publicGraph).toEqual(
      expect.arrayContaining([
        join('memory', 'public-entry.ts'),
        join('memory', 'builtin.ts'),
        join('memory', 'public-reader.ts'),
      ]),
    );

    // The manifest offers the subpath, types first.
    const manifest = readJson(join(engineDir, 'package.json'));
    const exportsField = manifest.exports as Record<string, Record<string, string>>;
    expect(Object.keys(exportsField)).toEqual(['.', './public', './testing']);
    expect(exportsField['./public']).toEqual({ types: './dist/public.d.ts', import: './dist/public.js' });
  });
});
