// PANT-5011 (D269): the owner's Drive is the owner's. Company records, equity and spending can sit in the chosen
// folders, so nothing a caller talks to may reach the Drive reader: only the `drive.*` operations, the CLI command
// that wraps them and the process wiring import it, and none of the modules a conversation runs reaches it through
// relative imports. Like the other boundary scans it reads syntax; it is lint, not a sandbox.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import {
  describeReference,
  inside,
  isRelativeSpecifier,
  reachedReferences,
  targetOf,
} from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** The Drive code itself: the Google reader and the one service over it. */
const DRIVE_DIRS = [join('adapters', 'drive'), 'drive'];

/** The only files outside the Drive code that may name it. */
const DOORS = [
  join('operations', 'ops', 'drive.ts'),
  // A type for the services a process holds, no code.
  join('operations', 'types.ts'),
  // Builds the service for the owner's operations.
  join('core', 'main.ts'),
];

/** The only files that may import the Drive operations. */
const OPERATION_DOORS = [join('operations', 'index.ts'), join('cli', 'commands', 'drive.ts')];

/** What a conversation runs: callers' words are read and answered here. */
const CALLER_ROOTS = [
  'answers',
  'calls',
  'channels',
  'events',
  join('http', 'public.ts'),
  'public',
  'safety',
  'screening',
  'takeover',
  'translation',
  'knowledge',
  join('phone', 'wiring.ts'),
  join('adapters', 'channel'),
  join('adapters', 'voice-runtime'),
  join('adapters', 'llm'),
  join('adapters', 'translation'),
];

const driveTarget = (src: string, target: string) => DRIVE_DIRS.some((dir) => inside(join(src, dir), target));

function importFindings(src: string): string[] {
  const out: string[] = [];
  for (const file of listSourceFiles(src)) {
    const at = relative(src, file);
    if (driveTarget(src, file)) continue;
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (!isRelativeSpecifier(ref.specifier)) continue;
      const target = targetOf(file, ref.specifier);
      const path = relative(src, target);
      if (driveTarget(src, target) && !DOORS.includes(at)) out.push(`${at}:${ref.line} imports ${path}`);
      if (path === join('operations', 'ops', 'drive') && !OPERATION_DOORS.includes(at))
        out.push(`${at}:${ref.line} imports ${path}`);
    }
  }
  return out;
}

function callerReach(src: string): string[] {
  const roots = CALLER_ROOTS.map((root) => join(src, root))
    .filter((path) => existsSync(path))
    .flatMap((path) => (path.endsWith('.ts') ? [path] : listSourceFiles(path)));
  return reachedReferences(src, roots)
    .filter((ref) => isRelativeSpecifier(ref.specifier) && driveTarget(src, targetOf(ref.file, ref.specifier)))
    .map((ref) => `${describeReference(src, ref)} reaches the owner's Drive`);
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-drive-wall-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/drive/service.ts': 'export const read = 1;\n',
    'src/operations/ops/drive.ts': "import { read } from '../../drive/service.js';\nexport { read };\n",
    'src/calls/host.ts': "import { finish } from './finish.js';\nexport { finish };\n",
    'src/calls/finish.ts': 'export const finish = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return join(dir, 'src');
}

describe("PANT-5011 the owner's Drive has no way to a caller", () => {
  it('only the Drive operations and the process wiring import the Drive code', () => {
    expect(importFindings(appSrc)).toEqual([]);
    for (const door of [...DOORS, ...OPERATION_DOORS]) expect(existsSync(join(appSrc, door)), door).toBe(true);
  });

  it('nothing a conversation runs reaches the Drive code', () => {
    expect(callerReach(appSrc)).toEqual([]);
    for (const root of CALLER_ROOTS.filter((root) => !root.endsWith('.ts')).slice(0, 3))
      expect(existsSync(join(appSrc, root)), root).toBe(true);
  });

  it('catches a call module that imports the Drive service, directly or through another file', () => {
    const direct = planted({ 'src/calls/finish.ts': "export { read as finish } from '../drive/service.js';\n" });
    expect(importFindings(direct)).toEqual([`calls/finish.ts:1 imports ${join('drive', 'service')}`]);
    expect(callerReach(direct)).toHaveLength(1);

    const through = planted({
      'src/calls/finish.ts': "export { read as finish } from '../operations/ops/drive.js';\n",
    });
    expect(importFindings(through)).toEqual([`calls/finish.ts:1 imports ${join('operations', 'ops', 'drive')}`]);
    expect(callerReach(through)).toEqual([expect.stringContaining("reaches the owner's Drive")]);
  });
});
