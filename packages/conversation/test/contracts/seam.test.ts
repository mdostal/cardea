// The foundation seam (s1-contracts): every foundation type S1 uses is defined
// in exactly one engine module, and anything still copied into the seam file
// names the stories that retire it.
import { readFileSync } from 'node:fs';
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

    const header = readFileSync(seamFile, 'utf8');
    expect(header).toContain('f4-engine-types');
    expect(header).toContain('f4-safety-types');
    // The seam holds only foundation types, and only those not yet on dev.
    const inSeam = [...found]
      .filter(([, files]) => files.includes(relative(engineSrc, seamFile)))
      .map(([name]) => name);
    expect(inSeam.every((name) => FOUNDATION_TYPES.includes(name))).toBe(true);
    expect(inSeam).toEqual(['NoToolsMarker']);
  });
});
