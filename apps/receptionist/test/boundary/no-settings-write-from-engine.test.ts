// B5.24: nothing the conversation engine runs can change the settings. A receptionist's settings
// (and the install's) are written in `settings/` only, reached through the operations layer; the
// engine and every other module have no write path. The scan reads source with the TypeScript
// compiler API; it is lint, not a sandbox.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import {
  describeReference,
  inside,
  isRelativeSpecifier,
  reachedReferences,
  targetOf,
} from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));

/** The directories that own settings writes: the settings model and the operations over it. */
const WRITERS = ['settings', 'operations'];

/**
 * Modules outside those directories that may hold a write path, each with the reason. Every one is
 * a composition root or the storage port the settings model writes through; none is reached from a
 * conversation.
 */
const ALLOWED: Record<string, string> = {
  [join('core', 'main.ts')]: 'builds the operation services the CLI, API and MCP run',
  [join('core', 'init.ts')]: 'seeds the settings of a receptionist it creates',
  [join('store', 'system-store.ts')]: 'the install-settings table, written only by settings/service.ts',
};

/** Names that hand out a settings write, wherever they are imported from. */
const WRITE_NAMES = [
  'createSettingsServices',
  'seedSettings',
  'writeSettings',
  'setSetting',
  'setAdapter',
  'setAnswerRules',
  'setAccountRules',
  'setInstallSetting',
  'saveInstallModel',
];

/** The modules whose exports are settings writes. */
const WRITE_MODULES = [join('settings', 'service')];

/**
 * Exports of a write module that only read: a module outside the writers may import these by name
 * (setup reads adapters and the OS user, recording reads the policy). Any other import of a write module,
 * a namespace import or a re-export included, is a finding.
 */
const READ_EXPORTS = ['osUserName', 'createSettingsChooser', 'readSettings', 'receptionistSettings'];

/** True when every import of `specifier` in `file` names only `READ_EXPORTS`. */
function readsOnly(file: string, specifier: string): boolean {
  let only = true;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === specifier
    ) {
      const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
      const named =
        ts.isImportDeclaration(node) &&
        node.importClause?.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.every((el) => READ_EXPORTS.includes((el.propertyName ?? el.name).text));
      if (!named) only = false;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      only = false;
    }
    ts.forEachChild(node, visit);
  };
  visit(parseFile(file));
  return only;
}

/** SQL that writes a settings table or the revision a running service compares. */
const SETTINGS_SQL =
  /\b(insert(\s+or\s+\w+)?\s+into|replace\s+into|update|delete\s+from)\s+["`[]?(install_settings|settings)\b|\bsettings_revision\b/i;

/** What in `engine` and in the app outside `settings/` and `operations/` could write the settings. */
function settingsWriteFindings(src: string, engine: string): string[] {
  const findings: string[] = [];
  const guarded = listSourceFiles(src).filter(
    (file) => !WRITERS.some((dir) => inside(join(src, dir), file)) && !(relative(src, file) in ALLOWED),
  );
  const engineFiles = listSourceFiles(engine);

  for (const ref of reachedReferences(src, guarded)) {
    if (ref.chain.length !== 1 || !isRelativeSpecifier(ref.specifier)) continue;
    const target = relative(src, targetOf(ref.file, ref.specifier));
    // Setup returns the wizard operation to its caller. Only operations may invoke it.
    if (
      (target === join('settings', 'wizard') && relative(src, ref.file) !== join('wizard', 'setup.ts')) ||
      (WRITE_MODULES.includes(target) && !readsOnly(ref.file, ref.specifier))
    ) {
      findings.push(`${describeReference(src, ref)} imports a settings write module`);
    }
  }
  for (const ref of reachedReferences(engine, engineFiles)) {
    if (ref.chain.length !== 1) continue;
    const leaves = isRelativeSpecifier(ref.specifier)
      ? !inside(engine, targetOf(ref.file, ref.specifier))
      : /receptionist|settings|operations/.test(ref.specifier);
    if (leaves) {
      findings.push(`engine ${describeReference(engine, ref)} reaches outside the engine`);
    }
  }

  for (const [root, file] of [
    ...guarded.map((f) => [src, f] as const),
    ...engineFiles.map((f) => [engine, f] as const),
  ]) {
    const sf = parseFile(file);
    const where = (node: ts.Node) =>
      `${root === engine ? 'engine ' : ''}${relative(root, file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const visit = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) &&
        (WRITE_NAMES.includes(ts.idText(node)) ||
          (ts.idText(node) === 'settingsWizard' && !ts.isPropertyAssignment(node.parent)))
      ) {
        findings.push(`${where(node)} names ${ts.idText(node)}`);
      } else if (
        (ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        SETTINGS_SQL.test(node.text)
      ) {
        findings.push(`${where(node)} writes a settings table`);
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

/** A fake app source tree and engine in TMPDIR: a settings service plus the given files. */
function planted(files: Record<string, string>): { src: string; engine: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-settings-write-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/settings/service.ts':
      "export function createSettingsServices() {}\nexport const sql = 'insert into settings (document) values (?)';\n",
    'src/operations/ops/settings.ts':
      "import { createSettingsServices } from '../../settings/service.js';\nexport const ops = createSettingsServices;\n",
    'src/core/main.ts':
      "import { createSettingsServices } from '../settings/service.js';\nexport { createSettingsServices };\n",
    'src/calls/host.ts': 'export const host = 1;\n',
    'engine/session.ts': 'export const session = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return { src: join(dir, 'src'), engine: join(dir, 'engine') };
}

describe('R0.15 settings: no write path from the engine (B5.24)', () => {
  it('no write path from the engine to settings', () => {
    expect(settingsWriteFindings(appSrc, engineSrc)).toEqual([]);
    // The scan reads the real trees: the engine and the app's conversation-side modules.
    expect(listSourceFiles(engineSrc).map((file) => relative(engineSrc, file))).toEqual(
      expect.arrayContaining(['session.ts', 'rules.ts', join('trust', 'rules-default.ts')]),
    );
    // Every allowed exception still exists, so the list cannot go stale unnoticed.
    const files = listSourceFiles(appSrc).map((file) => relative(appSrc, file));
    expect(files).toEqual(expect.arrayContaining(Object.keys(ALLOWED)));
    expect(files).toEqual(
      expect.arrayContaining([join('calls', 'host.ts'), join('channels', 'host.ts'), join('screening', 'source.ts')]),
    );
  });

  it.each([
    [
      'src/calls/host.ts',
      "import { createSettingsServices } from '../settings/service.js';\nexport { createSettingsServices };\n",
    ],
    ['src/channels/host.ts', "import * as settings from '../settings/service.js';\nexport { settings };\n"],
    [
      'src/wizard/apply.ts',
      "import { osUserName, createSettingsServices as make } from '../settings/service.js';\nexport { osUserName, make };\n",
    ],
    [
      'src/recording/reader.ts',
      "import { readSettings, seedSettings as seed } from '../settings/service.js';\nexport { readSettings, seed };\n",
    ],
    ['src/calls/host.ts', "import { createSettingsWizard as make } from '../settings/wizard.js';\nexport { make };\n"],
    ['src/calls/finish.ts', 'export const save = (ctx: any) => ctx.services.settingsWizard();\n'],
    ['src/wizard/apply.ts', 'export const write = (ctx: any) => ctx.settings.setAdapter();\n'],
    ['src/wizard/setup.ts', "export { createSettingsChooser } from '../settings/service.js';\n"],
    ['src/wizard/steps/core.ts', "export const load = () => import('../../settings/service.js');\n"],
    [
      'src/screening/source.ts',
      'export const save = (s: { writeSettings(d: unknown): void }) => s.writeSettings({});\n',
    ],
    ['src/safety/factories.ts', "export const sql = 'UPDATE settings SET document = ?';\n"],
    ['src/events/journal.ts', 'export const sql = `insert or replace into settings (document) values (?)`;\n'],
    [
      'src/calls/finish.ts',
      'export const bump = "update meta set value = value + 1 where key = \'settings_revision\'";\n',
    ],
    ['src/http/public.ts', "export const sql = 'insert into install_settings (key, value) values (?, ?)';\n"],
    ['engine/session.ts', "export const sql = 'delete from settings';\n"],
    ['engine/trust/x.ts', "import { seedSettings } from '../../src/settings/service.js';\nexport { seedSettings };\n"],
    [
      'engine/y.ts',
      "import type { SettingsService } from '@cardea/receptionist/settings';\nexport type S = SettingsService;\n",
    ],
  ])('rejects a planted settings write in %s', (path, contents) => {
    const { src, engine } = planted({ [path]: contents });
    const findings = settingsWriteFindings(src, engine);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join('\n')).toContain(path.replace(/^(src|engine)\//, ''));
  });

  it('accepts settings writes in settings/, operations/ and the allowed composition roots, and read-only imports', () => {
    const { src, engine } = planted({
      'src/core/init.ts': "import { seedSettings } from '../settings/service.js';\nexport { seedSettings };\n",
      'src/recording/reader.ts':
        "import { readSettings } from '../settings/service.js';\nexport const read = readSettings;\n",
      'src/wizard/apply.ts': "import { osUserName } from '../settings/service.js';\nexport const who = osUserName;\n",
      'src/wizard/setup.ts':
        "import { createSettingsChooser as chooser } from '../settings/service.js';\nexport { chooser };\n",
      'src/calls/host.ts': "export const sql = 'select document from settings where singleton = 1';\n",
    });
    expect(settingsWriteFindings(src, engine)).toEqual([]);
  });
});
