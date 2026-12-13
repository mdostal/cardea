// The foundation seam (s1-contracts): every foundation type S1 uses is defined
// in exactly one engine module. The seam file that held structural copies is
// retired: its last type, `NoToolsMarker`, now lives in `src/trust/no-tools.ts`
// (f5-memory-contract-builtin).
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const engineSrc = fileURLToPath(new URL('../../src', import.meta.url));
const seamFile = join(engineSrc, 'seam', 'foundation-types.ts');

const FOUNDATION_TYPES = [
  'Turn',
  'Reply',
  'ReplyEvent',
  'TurnHandler',
  'ContactRef',
  'ContentPart',
  'ConversationLimits',
  'GuardVerdict',
  'GuardReasonCode',
  'ConversationMonitor',
  'OutputGuard',
  'TrustedRules',
  'RulesProvider',
  'ModelInput',
  'NoToolsMarker',
  'Transport',
];

/** Every top-level type, interface or class declaration in the engine source, by name. */
function definitions(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of listSourceFiles(engineSrc)) {
    const sf = parseFile(file);
    for (const node of sf.statements) {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isClassDeclaration(node)) &&
        node.name
      ) {
        const list = found.get(node.name.text) ?? [];
        list.push(relative(engineSrc, file));
        found.set(node.name.text, list);
      }
    }
  }
  return found;
}

/** Names the engine entry exports. */
function entryExports(): Set<string> {
  const names = new Set<string>();
  for (const node of parseFile(join(engineSrc, 'index.ts')).statements) {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) names.add(element.name.text);
    }
  }
  return names;
}

describe('foundation seam', () => {
  it('foundation types are defined once', () => {
    const found = definitions();
    const exported = entryExports();
    for (const name of FOUNDATION_TYPES) {
      expect(found.get(name), name).toHaveLength(1);
      expect(exported.has(name), `${name} is exported`).toBe(true);
    }

    // The seam is retired: no structural copy of a foundation type is left.
    expect(existsSync(seamFile)).toBe(false);
    expect(found.get('NoToolsMarker')).toEqual([join('trust', 'no-tools.ts')]);
  });
});
