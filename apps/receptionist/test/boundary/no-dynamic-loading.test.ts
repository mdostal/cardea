// B4.14: adapters are registered statically. Nothing under `src/` loads a module at run time, finds
// adapters by listing a directory or takes an adapter path from the environment. The scan reads the
// source with the TypeScript compiler API; it is lint, not a sandbox.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { ADAPTERS } from '../../src/adapters/index.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/**
 * The CLI entry checks the Node version before it loads anything that may need a newer Node, so it
 * imports the rest of the program with `import(`. Each specifier is a string literal and none of
 * them points into `adapters/`; any other `import(` anywhere is a finding.
 */
const BOOTSTRAP = join('cli', 'main.ts');

/** Files that may list a directory, each with what they list. None of it is an adapter. */
const DIRECTORY_LISTERS: Readonly<Record<string, string>> = {
  [join('assistants', 'starters.ts')]: "the starter personas, shipped and the operator's own (YAML words, no code)",
  [join('store', 'migrate.ts')]: 'the numbered .sql migration files',
  [join('store', 'slug.ts')]:
    'leftover work directories, the receptionist directories doctor checks and the tree of a receptionist directory being adopted',
  [join('lifecycle', 'paths.ts')]:
    'adapter and recording directories copied into a backup (never symlinks or adapters)',
  [join('lifecycle', 'backup-restore.ts')]: 'entries of a backup directory being restored',
  [join('lifecycle', 'storage-copy.ts')]: 'backup and recording files copied to the install storage adapter',
  [join('adapters', 'storage', 'fs-store.ts')]: 'files stored in a local or folder storage adapter',
  [join('adapters', 'channel', 'meet-browser', 'chrome.ts')]:
    "whether the receptionist's own Chrome profile folder holds anything yet (a count; no name is read, never code)",
  [join('data-handling', 'recordings.ts')]: 'the local recording files of a call being erased',
  [join('recording', 'local-recordings.ts')]:
    'the call recordings kept in a receptionist directory (sound, never code)',
  [join('room-sound', 'clips.ts')]:
    "the operator's own room sound clips of a kind in the install (WAV files, never code)",
  [join('update', 'source.ts')]: 'the release archives in a folder update source (data, verified before use)',
  [join('update', 'verify.ts')]: 'the trusted Ed25519 public keys in release-keys/ (PEM files, never code)',
  [join('update', 'send.ts')]:
    'the release archives in the folder a signed release is sent from (data, verified before it is sent)',
  [join('operations', 'ops', 'host.ts')]:
    'the host-pending-<label>.json records of rent orders with an unknown outcome in the Cardea home (JSON, never code)',
  [join('character', 'voice-sample.ts')]:
    'the voice samples of one voice in a receptionist directory, to find one already made (sound, never code)',
  [join('character', 'library.ts')]: 'the character folders in the install library (data, never code)',
  [join('operations', 'ops', 'character-starters.ts')]:
    'the character folders inside a folder the operator names, for the starter gallery (data, never code)',
  [join('share', 'install-index.ts')]:
    'the text files of the character folders, read into the private index of a share (data, never code)',
};

const LISTING_CALLS = ['readdir', 'readdirSync', 'opendir', 'opendirSync', 'glob', 'globSync'];
const LOADER_NAMES = ['require', 'createRequire'];
/** An environment name that could carry an adapter or plugin location. */
const ADAPTER_ENV_NAME = /^[A-Z][A-Z0-9_]*(ADAPTER|PLUGIN)[A-Z0-9_]*$/;

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function dynamicLoadingFindings(src: string): string[] {
  const findings: string[] = [];
  for (const file of listSourceFiles(src)) {
    const rel = relative(src, file);
    const sf = parseFile(file);
    const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    for (const ref of collectModuleReferences(sf)) {
      if (ref.kind === 'require' || ref.kind === 'import-equals') {
        findings.push(`${rel}:${ref.line} require( ${ref.specifier}`);
      } else if (ref.kind === 'dynamic-import') {
        const literal = ref.specifier !== '<non-literal>';
        const target = ref.specifier.startsWith('.') ? resolve(dirname(file), ref.specifier) : undefined;
        const intoAdapters = target !== undefined && inside(join(src, 'adapters'), target);
        if (rel !== BOOTSTRAP || !literal || intoAdapters) findings.push(`${rel}:${ref.line} import( ${ref.specifier}`);
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const name = ts.idText(node);
        if (LOADER_NAMES.includes(name)) findings.push(`${rel}:${at(node)} names ${name}`);
        if (LISTING_CALLS.includes(name) && DIRECTORY_LISTERS[rel] === undefined) {
          findings.push(`${rel}:${at(node)} lists a directory with ${name}`);
        }
        // env.CARDEA_ADAPTER_DIR, process.env.PLUGIN_PATH: a property read by an environment-style name.
        if (ADAPTER_ENV_NAME.test(name) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
          findings.push(`${rel}:${at(node)} reads ${name} from the environment`);
        }
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        // env['CARDEA_ADAPTER_DIR'] and any other spelling of such a name.
        if (ADAPTER_ENV_NAME.test(node.text)) {
          findings.push(`${rel}:${at(node)} names the environment variable ${node.text}`);
        }
        if (LOADER_NAMES.includes(node.text)) findings.push(`${rel}:${at(node)} names ${node.text} in a string`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

/** The identifiers the static list names, read from `adapters/index.ts`, and the modules it imports. */
function staticList(src: string): { entries: number; imports: string[]; dynamic: boolean } {
  const sf = parseFile(join(src, 'adapters', 'index.ts'));
  let entries = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'ADAPTERS') {
      const find = (n: ts.Node): void => {
        if (ts.isArrayLiteralExpression(n)) entries = n.elements.length;
        else ts.forEachChild(n, find);
      };
      if (node.initializer) find(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const refs = collectModuleReferences(sf);
  return {
    entries,
    imports: refs.filter((ref) => ref.kind === 'import').map((ref) => ref.specifier),
    dynamic: refs.some((ref) => ref.kind !== 'import' && ref.kind !== 'export'),
  };
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(path: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-static-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(dirname(join(src, path)), { recursive: true });
  writeFileSync(join(src, path), contents);
  return src;
}

describe('no dynamic loading (B4.14)', () => {
  it('adapters are registered statically', () => {
    expect(dynamicLoadingFindings(appSrc)).toEqual([]);

    // The list is one array literal of imported descriptors: as many entries as adapters at run
    // time, every import a static one with a literal path inside `adapters/`.
    const list = staticList(appSrc);
    expect(list.entries).toBe(ADAPTERS.length);
    expect(list.entries).toBeGreaterThan(0);
    expect(list.dynamic).toBe(false);
    for (const specifier of list.imports) {
      expect(specifier === '@cardea/conversation' || specifier.startsWith('./'), specifier).toBe(true);
    }
    expect(Object.isFrozen(ADAPTERS)).toBe(true);
    expect(ADAPTERS.map((adapter) => adapter.id)).toContain('secrets.local');
    expect(new Set(ADAPTERS.map((adapter) => adapter.id)).size).toBe(ADAPTERS.length);
  });

  it.each([
    ['core/load.ts', "export const load = (name: string) => import('../adapters/' + name + '.js');\n"],
    ['core/load.ts', "export const load = () => import('../adapters/secrets-local.js');\n"],
    ['adapters/index.ts', "export const load = () => import('./secrets-local.js');\n"],
    ['cli/main.ts', "const { ADAPTERS } = await import('../adapters/index.js');\nexport { ADAPTERS };\n"],
    ['cli/main.ts', 'const path = process.argv[2];\nexport const mod = await import(path);\n'],
    ['core/load.ts', "const fs = require('node:fs');\nexport { fs };\n"],
    [
      'core/load.ts',
      "import { createRequire } from 'node:module';\nexport const r = createRequire(import.meta.url);\n",
    ],
    ['core/load.ts', "import fs = require('node:fs');\nexport { fs };\n"],
    ['adapters/discover.ts', "import { readdirSync } from 'node:fs';\nexport const found = readdirSync(__dirname);\n"],
    ['core/discover.ts', "import { readdir } from 'node:fs/promises';\nexport const found = readdir('adapters');\n"],
    ['core/discover.ts', "import * as fs from 'node:fs';\nexport const found = fs.globSync('adapters/*.js');\n"],
    ['core/env.ts', 'export const dir = process.env.CARDEA_ADAPTER_DIR;\n'],
    ['core/env.ts', "export const dir = (env: Record<string, string>) => env['CARDEA_ADAPTERS_PATH'];\n"],
    ['core/env.ts', 'export const dir = (env: Record<string, string>) => env.CARDEA_PLUGIN_PATH;\n'],
    ['core/env.ts', "const NAME = 'CARDEA_ADAPTER_MODULE';\nexport const dir = process.env[NAME];\n"],
  ])('fails on a planted dynamic load in %s: %s', (path, contents) => {
    expect(dynamicLoadingFindings(planted(path, contents))).not.toEqual([]);
  });

  it('accepts the bootstrap imports, the migration listing and ordinary environment reads', () => {
    for (const [path, contents] of [
      [
        'cli/main.ts',
        "const { Command } = await import('commander');\nexport const c = await import('../core/main.js');\nexport { Command };\n",
      ],
      [
        'store/migrate.ts',
        "import { readdirSync } from 'node:fs';\nexport const files = (dir: string) => readdirSync(dir);\n",
      ],
      [
        'core/env.ts',
        "export const port = process.env.CARDEA_PORT;\nexport const name = 'CARDEA_SECRET__STUDIO__SECRETS_PLOCAL__PROBE';\n",
      ],
    ] as const) {
      expect(dynamicLoadingFindings(planted(path, contents)), path).toEqual([]);
    }
  });
});
