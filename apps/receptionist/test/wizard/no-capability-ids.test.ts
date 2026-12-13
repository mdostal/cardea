// R0.16, R0.17: no hard-coded capability ids (B6.10). The wizard, settings, CLI and HTTP layers take
// capabilities from the id list (`src/capabilities.ts`) and the preset table, never by spelling one
// out, so a new adapter of a reserved capability needs no change there. The scan reads the source
// with the TypeScript compiler API and reports every string literal, or literal part of a template,
// that is exactly a capability id. Comments and identifiers are not read: `secrets` is an ordinary
// variable name. Adapter ids such as `memory.builtin` and answer keys such as `adapters.memory` are
// not capability ids, and neither is `field: 'email'`, which names an input of an operation.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** The layers that must not name a capability. */
const GUARDED = ['wizard', 'settings', 'cli', 'http'];

/**
 * The preset table, the one place under the guarded layers that may name a capability: what each
 * receptionist type starts with. The settings model holds it; the wizard reads it into the types
 * setup offers, asking for every capability on the id list but `secrets` and requiring `memory`.
 */
const PRESET_TABLE = [join('settings', 'presets.ts'), join('wizard', 'steps', 'core.ts')];

/** True for the value of a property called `field`: the input an option or argument of a command fills. */
const namesAField = (node: ts.Node): boolean =>
  ts.isPropertyAssignment(node.parent) && node.parent.initializer === node && node.parent.name.getText() === 'field';

function capabilityIdFindings(src: string): string[] {
  const ids = new Set<string>(CAPABILITY_IDS);
  const findings: string[] = [];
  for (const dir of GUARDED) {
    for (const file of listSourceFiles(join(src, dir))) {
      const rel = relative(src, file);
      if (PRESET_TABLE.includes(rel)) continue;
      const sf = parseFile(file);
      const visit = (node: ts.Node): void => {
        if (
          (ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node) ||
            ts.isTemplateMiddle(node) ||
            ts.isTemplateTail(node)) &&
          ids.has(node.text) &&
          !namesAField(node)
        ) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          findings.push(`${rel}:${line + 1}: ${node.getText(sf)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A source tree with one file under each guarded layer, `path` holding `contents`. */
function planted(path: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-capability-ids-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  for (const layer of GUARDED) {
    mkdirSync(join(src, layer), { recursive: true });
    writeFileSync(join(src, layer, 'index.ts'), 'export {};\n');
  }
  mkdirSync(dirname(join(src, path)), { recursive: true });
  writeFileSync(join(src, path), contents);
  return src;
}

describe('R0.16 wizard: capabilities come from the id list', () => {
  it('no hard-coded capability ids', () => {
    expect(capabilityIdFindings(appSrc)).toEqual([]);
  });

  it.each([
    ['wizard/steps/numbers.ts', "export const NUMBERS = 'numbers';\n"],
    ['settings/service.ts', "export const isSecrets = (capability: string) => capability === 'secrets';\n"],
    ['cli/commands/setup.ts', 'export const ask = (answers: Record<string, unknown>) => answers[`calendar`];\n'],
    ['http/routes/voice.ts', `export const key = (slug: string) => \`voice_runtime\${slug}\`;\n`],
    ['settings/types.ts', "export type Phone = { capability: 'channel' };\n"],
  ])('fails on a capability id planted in %s', (path, contents) => {
    const findings = capabilityIdFindings(planted(path, contents));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(new RegExp(`^${path}:1: `));
  });

  it('accepts the id list, adapter ids, answer keys, comments and the preset table', () => {
    const accepted = [
      [
        'wizard/choices.ts',
        "import { CAPABILITY_IDS } from '../capabilities.js';\nexport const all = [...CAPABILITY_IDS];\n",
      ],
      ['settings/defaults.ts', "export const memory = 'memory.builtin';\nexport const key = 'adapters.memory';\n"],
      [
        'cli/commands/help.ts',
        '// The `numbers` capability is asked last.\nexport const secrets = new Map<string, string>();\n',
      ],
      ['cli/commands/contacts.ts', "export const option = { flags: '--email <address>', field: 'email' };\n"],
      ['settings/presets.ts', "export const asks = (capability: string) => capability === 'memory';\n"],
    ];
    for (const [path = '', contents = ''] of accepted) {
      expect(capabilityIdFindings(planted(path, contents)), path).toEqual([]);
    }
  });
});
