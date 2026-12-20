// PANT-2880 (D38, D68, D81): what a guest said, and the internal reason for a contact's level, never
// reach a prompt or the public listener. A proposal is built, stored and sent on the operator's side
// only: no module a conversation or the public listener is made of can reach the contract, the sink
// adapters or the operation that handles a proposal, and none names `level_reason`. The scan reads
// source with the TypeScript compiler API; it is lint, not a sandbox, and the operation tests prove
// the same at run time (the contact's words come back only as marked data).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles } from '../../../../test/support/source-scan.js';
import { describeReference, reachedReferences, sourceFileOf } from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));

/** What builds a prompt or serves a visitor: the conversation, its guards, its channels and the public listener. */
const VISITOR_ROOTS = [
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
  join('phone', 'wiring.ts'),
  join('phone', 'forward-targets.ts'),
];

/** The modules that make, hold or send a proposal. */
const SINK_MODULES = [
  join('contracts', 'contacts-sink.ts'),
  join('adapters', 'contacts-sink'),
  join('core', 'contacts-sink.ts'),
  join('core', 'call-contacts.ts'),
  join('contacts-outbox'),
  join('operations', 'ops', 'contacts-sink.ts'),
  join('operations', 'ops', 'contacts-outbox.ts'),
];
const isSinkModule = (rel: string) => SINK_MODULES.some((module) => rel === module || rel.startsWith(`${module}/`));

/** The files that may name the internal reason: the contract that types it, and nothing else. */
const MAY_NAME_LEVEL_REASON = [join('contracts', 'contacts-sink.ts')];

function rootFiles(src: string): string[] {
  return VISITOR_ROOTS.map((root) => join(src, root))
    .filter((path) => existsSync(path))
    .flatMap((path) => (path.endsWith('.ts') ? [path] : listSourceFiles(path)));
}

/** Every way a visitor-facing module reaches a sink module, and every visitor-facing file that names the reason. */
function leaks(src: string): string[] {
  const findings: string[] = [];
  for (const ref of reachedReferences(src, rootFiles(src))) {
    if (!ref.specifier.startsWith('.')) continue;
    const target = sourceFileOf(ref.file, ref.specifier);
    if (target !== undefined && isSinkModule(relative(src, target))) {
      findings.push(`${describeReference(src, ref)} reaches ${relative(src, target)}`);
    }
  }
  return findings;
}

const NAMES_REASON = /level_reason|levelReason/;

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-sink-reach-'));
  scratch.push(dir);
  const all: Record<string, string> = {
    'src/contracts/contacts-sink.ts': 'export const contactProposalSchema = 1;\n',
    'src/calls/host.ts': "import { x } from './finish.js';\nexport { x };\n",
    'src/calls/finish.ts': 'export const x = 1;\n',
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return join(dir, 'src');
}

describe('contacts_sink stays out of every prompt and the public listener (D38, D68, D81)', () => {
  it('no module a conversation or the public listener is made of can reach a proposal', () => {
    expect(leaks(appSrc)).toEqual([]);
    // The roots exist and reach the modules a conversation runs, so an empty finding is not an empty scan.
    for (const root of VISITOR_ROOTS) expect(existsSync(join(appSrc, root)), root).toBe(true);
    const reached = new Set(reachedReferences(appSrc, rootFiles(appSrc)).map((ref) => relative(appSrc, ref.file)));
    expect(reached.size).toBeGreaterThan(60);
    expect(reached).toContain(join('calls', 'host.ts'));
    for (const module of SINK_MODULES) expect(existsSync(join(appSrc, module)), module).toBe(true);
  });

  it.each([
    [
      'calls/finish.ts',
      "import { contactProposalSchema } from '../contracts/contacts-sink.js';\nexport const y = contactProposalSchema;\n",
    ],
    ['calls/finish.ts', "export const load = () => import('../adapters/contacts-sink/none.js');\n"],
    ['public/mount.ts', "export * from '../contracts/contacts-sink.js';\n"],
  ])('catches a planted import in %s', (path, contents) => {
    const files: Record<string, string> = {
      [`src/${path}`]: contents,
      'src/adapters/contacts-sink/none.ts': 'export const none = 1;\n',
    };
    expect(leaks(planted(files))).toHaveLength(1);
  });

  it('level_reason is named by the contract and by nothing a visitor or a prompt can reach', () => {
    const naming = listSourceFiles(appSrc)
      .filter((file) => NAMES_REASON.test(readFileSync(file, 'utf8')))
      .map((file) => relative(appSrc, file));
    expect(
      naming.every(
        (file) => MAY_NAME_LEVEL_REASON.includes(file) || file.startsWith(join('adapters', 'contacts-sink')),
      ),
    ).toBe(true);
    expect(naming).toContain(join('contracts', 'contacts-sink.ts'));
    // The engine, which builds every prompt, never names it or the contract.
    for (const file of listSourceFiles(engineSrc)) {
      const text = readFileSync(file, 'utf8');
      expect(NAMES_REASON.test(text), relative(engineSrc, file)).toBe(false);
      expect(/contacts[-_]sink/.test(text), relative(engineSrc, file)).toBe(false);
    }
    // The operations never put the reason in an output: the schema of every sink operation has no such field.
    const operation = readFileSync(join(appSrc, 'operations', 'ops', 'contacts-sink.ts'), 'utf8');
    expect(NAMES_REASON.test(operation)).toBe(false);
  });
});
