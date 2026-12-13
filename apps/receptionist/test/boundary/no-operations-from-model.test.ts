// B5.27: the model the visitor talks to cannot reach an operation. Everything a conversation runs
// (the engine, the call and channel hosts, screening, the safety guards, the public listener, the
// model, voice and channel adapters, live events and translation) is listed as a root; nothing they
// reach through relative imports may be in `operations/`, `settings/` or `control/`. A type-only
// import counts too: a module that needs an operations type gets it from a neutral module instead.
// The scan reads source with the TypeScript compiler API; it is lint, not a sandbox.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles } from '../../../../test/support/source-scan.js';
import { describeReference, isRelativeSpecifier, reachedReferences, targetOf } from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));

/** The visitor-facing modules of the app: directories, or single files where the directory also holds operator code. */
const ROOTS = [
  'answers',
  'adapters',
  'calls',
  'channels',
  'contracts',
  'events',
  join('http', 'public.ts'),
  'public',
  'safety',
  'screening',
  'takeover',
  'translation',
  join('phone', 'wiring.ts'),
  join('phone', 'forward-targets.ts'),
];

/** The directories that hold operations, the settings model or operator control. */
const OPERATOR_DIRS = ['operations', 'settings', 'control'];

const isFileRoot = (root: string) => root.endsWith('.ts');

/** The source files of the roots that exist under `src`; the real tree is checked to have them all. */
function rootFiles(src: string): string[] {
  return ROOTS.map((root) => join(src, root))
    .filter((path) => existsSync(path))
    .flatMap((path) => (isFileRoot(path) ? [path] : listSourceFiles(path)));
}

const operatorDir = (rel: string) => OPERATOR_DIRS.find((dir) => rel === dir || rel.startsWith(`${dir}${sep}`));

/** The modules the roots reach, and every reference among them that leads into an operator directory. */
function modelReach(src: string, engine: string): { reached: string[]; findings: string[] } {
  const findings: string[] = [];
  const reached = new Set<string>();
  for (const ref of reachedReferences(src, rootFiles(src))) {
    reached.add(relative(src, ref.file));
    if (isRelativeSpecifier(ref.specifier)) {
      const dir = operatorDir(relative(src, targetOf(ref.file, ref.specifier)));
      if (dir !== undefined) findings.push(`${describeReference(src, ref)} reaches ${dir}/`);
    } else if (/(^|\/)(operations|settings|control)(\/|$)/.test(ref.specifier)) {
      findings.push(`${describeReference(src, ref)} names an operator module`);
    }
  }
  // The engine is reached by its package name, so it is scanned as its own tree: it may name no
  // operator module and no module of the app.
  for (const ref of reachedReferences(engine, listSourceFiles(engine))) {
    reached.add(`engine ${relative(engine, ref.file)}`);
    const leaves = isRelativeSpecifier(ref.specifier)
      ? relative(engine, targetOf(ref.file, ref.specifier)).startsWith('..')
      : /(^|\/)(operations|settings|control|receptionist)(\/|$)/.test(ref.specifier);
    if (leaves && ref.chain.length === 1) findings.push(`engine ${describeReference(engine, ref)} leaves the engine`);
  }
  return { reached: [...reached].sort(), findings };
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fake app source tree and engine in TMPDIR: an operation, a settings and a control module plus the given files. */
function planted(files: Record<string, string>): { src: string; engine: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-model-reach-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/operations/registry.ts': 'export class ConfirmationRequiredError extends Error {}\n',
    'src/operations/types.ts': 'export interface StoredCall { id: string }\n',
    'src/settings/service.ts': 'export function setSetting() {}\n',
    'src/control/untrusted.ts': 'export const untrusted = 1;\n',
    'src/calls/host.ts': "import { finish } from './finish.js';\nexport { finish };\n",
    'src/calls/finish.ts': 'export const finish = 1;\n',
    'engine/session.ts': 'export const session = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return { src: join(dir, 'src'), engine: join(dir, 'engine') };
}

describe('R0.15 settings: no operation from the visitor-facing model (B5.27)', () => {
  it('no operation is reachable from the visitor-facing model', () => {
    const { reached, findings } = modelReach(appSrc, engineSrc);
    expect(findings).toEqual([]);
    // The list is read from the real tree: the roots exist and reach the modules a conversation runs.
    for (const root of ROOTS) expect(existsSync(join(appSrc, root)), root).toBe(true);
    expect(reached).toEqual(
      expect.arrayContaining([
        join('calls', 'host.ts'),
        join('calls', 'sqlite-store.ts'),
        join('channels', 'host.ts'),
        join('recording', 'host.ts'),
        join('recording', 'control.ts'),
        join('channels', 'local', 'service.ts'),
        join('screening', 'source.ts'),
        join('safety', 'factories.ts'),
        join('http', 'public.ts'),
        join('adapters', 'llm', 'ai-sdk.ts'),
        'engine session.ts',
        `engine ${join('trust', 'rules-default.ts')}`,
      ]),
    );
    expect(reached.length).toBeGreaterThan(80);
  });

  it.each([
    [
      'calls/host.ts',
      "import { ConfirmationRequiredError } from '../operations/registry.js';\nexport { ConfirmationRequiredError };\n",
    ],
    [
      'calls/sqlite-store.ts',
      "import type { StoredCall } from '../operations/types.js';\nexport type S = StoredCall;\n",
    ],
    ['screening/source.ts', "export const load = () => import('../settings/service.js');\n"],
    ['public/mount.ts', "export * from '../control/untrusted.js';\n"],
    ['http/public.ts', "export type T = import('../operations/types.js').StoredCall;\n"],
    ['adapters/llm/adapter.ts', "import { x } from 'apps/receptionist/src/operations/registry.js';\nexport { x };\n"],
  ])('rejects a planted operator import in %s', (path, contents) => {
    const { src, engine } = planted({ [`src/${path}`]: contents });
    const { findings } = modelReach(src, engine);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join('\n')).toContain(path);
  });

  it('rejects an operator module reached through another module, and an engine that leaves its tree', () => {
    // A visitor-facing module imports a helper outside the roots, and the helper imports an operation.
    const indirect = planted({
      'src/core/helper.ts': "import { setSetting } from '../settings/service.js';\nexport { setSetting };\n",
      'src/calls/finish.ts': "import { setSetting } from '../core/helper.js';\nexport const finish = setSetting;\n",
    });
    expect(modelReach(indirect.src, indirect.engine).findings).toEqual([
      'core/helper.ts:1 ../settings/service.js via calls/finish.ts reaches settings/',
    ]);

    const engine = planted({
      'engine/session.ts': "import { setSetting } from '../src/settings/service.js';\nexport { setSetting };\n",
    });
    expect(modelReach(engine.src, engine.engine).findings).toEqual([
      'engine session.ts:1 ../src/settings/service.js leaves the engine',
    ]);
  });

  it('accepts visitor-facing modules that import elsewhere', () => {
    const { src, engine } = planted({
      'src/calls/records.ts': 'export interface StoredCall { id: string }\n',
      'src/calls/sqlite-store.ts': "import type { StoredCall } from './records.js';\nexport type S = StoredCall;\n",
      // An operation may import a visitor-facing module; the reverse is what the boundary forbids.
      'src/operations/ops/calls.ts':
        "import type { StoredCall } from '../../calls/records.js';\nexport type S = StoredCall;\n",
    });
    expect(modelReach(src, engine).findings).toEqual([]);
  });
});
