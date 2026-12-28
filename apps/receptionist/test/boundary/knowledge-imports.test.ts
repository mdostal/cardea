// M5.21 (D38): a conversation reaches a receptionist's knowledge through one module. The scan reads
// source with the TypeScript compiler API, like the other boundary tests; it is lint, not a sandbox.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { inside, isRelativeSpecifier, targetOf } from '../support/import-graph.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const engineSrc = fileURLToPath(new URL('../../../../packages/conversation/src', import.meta.url));

/** Where a caller's words are read and answered; one that does not exist yet is covered from its first file. */
const CONVERSATION_DIRS = [
  'calls',
  'screening',
  'talk',
  'channels',
  'phone',
  'takeover',
  'translation',
  'recording',
  'events',
  join('adapters', 'channel'),
  join('adapters', 'voice-runtime'),
  join('adapters', 'translation'),
  join('adapters', 'llm'),
];

const DOOR = join('knowledge', 'public-knowledge');

/** Method names that reach past the door: the graph, or an adapter's own public reader. */
const FORBIDDEN_CALLS = ['graph', 'public'];

/** The graph surface of the engine's `public` entry; a conversation needs none of it. */
const GRAPH_NAMES = ['KnowledgeGraph', 'KnowledgeNode', 'GraphStorage', 'createBuiltinMemory', 'memoryBuiltin'];

const conversationFiles = (src: string) =>
  CONVERSATION_DIRS.map((dir) => join(src, dir))
    .filter((dir) => existsSync(dir))
    .flatMap(listSourceFiles);

function findings(src: string): string[] {
  const out: string[] = [];
  for (const file of conversationFiles(src)) {
    const at = relative(src, file);
    const source = parseFile(file);
    for (const ref of collectModuleReferences(source)) {
      if (!isRelativeSpecifier(ref.specifier)) continue;
      const target = targetOf(file, ref.specifier);
      const path = relative(src, target);
      if (inside(join(src, 'knowledge'), target) && path !== DOOR) out.push(`${at}:${ref.line} imports ${path}`);
      if (inside(join(src, 'adapters', 'memory'), target)) out.push(`${at}:${ref.line} imports ${path}`);
    }
    const visit = (node: ts.Node): void => {
      const line = () => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      if (ts.isPropertyAccessExpression(node) && FORBIDDEN_CALLS.includes(node.name.text)) {
        out.push(`${at}:${line()} reaches .${node.name.text}`);
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        const name = node.argumentExpression.text;
        if (FORBIDDEN_CALLS.includes(name)) out.push(`${at}:${line()} reaches .${name}`);
      }
      if (ts.isIdentifier(node) && GRAPH_NAMES.includes(ts.idText(node))) {
        out.push(`${at}:${line()} names ${ts.idText(node)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(files: Record<string, string>): string {
  const src = join(mkdtempSync(join(tmpdir(), 'cardea-knowledge-imports-')), 'src');
  scratch.push(dirname(src));
  for (const dir of CONVERSATION_DIRS) mkdirSync(join(src, dir), { recursive: true });
  for (const [path, contents] of Object.entries(files)) writeFileSync(join(src, path), contents);
  return src;
}

describe('M5.21 knowledge imports', () => {
  it('one door to the caller', () => {
    expect(findings(appSrc)).toEqual([]);
    // The scan reads the real directories.
    expect(conversationFiles(appSrc).length).toBeGreaterThan(30);

    expect(
      findings(
        planted({
          'calls/rogue.ts':
            "export const peek = (memory: { graph(w: string): unknown }) => memory.graph('operator');\n",
        }),
      ),
    ).toEqual(['calls/rogue.ts:1 reaches .graph']);
  });

  it.each([
    ["import { project } from '../knowledge/projection.js';\nexport { project };\n", 'imports knowledge/projection'],
    ["export const load = () => import('../knowledge/kinds.js');\n", 'imports knowledge/kinds'],
    [
      "import type { SqlStore } from '../adapters/memory/builtin/index.js';\nexport type S = SqlStore;\n",
      'imports adapters/memory/builtin/index',
    ],
    ['export const f = (m: { public(): unknown }) => m.public();\n', 'reaches .public'],
    ["export const f = (m: Record<string, () => unknown>) => m['graph']?.();\n", 'reaches .graph'],
    ["import type { KnowledgeGraph } from '@cardea/conversation/public';\nexport type G = KnowledgeGraph;\n", 'names'],
  ])('rejects %j', (contents, problem) => {
    expect(findings(planted({ 'calls/rogue.ts': contents })).join('\n')).toContain(problem);
  });

  it('accepts the door itself', () => {
    const contents =
      "import { publicKnowledgeFor } from '../knowledge/public-knowledge.js';\nexport { publicKnowledgeFor };\n";
    expect(findings(planted({ 'calls/answers.ts': contents }))).toEqual([]);
  });

  it('the engine has no graph on its turn path', () => {
    const turnPath = ['loop', 'safety', 'trust'].flatMap((dir) => listSourceFiles(join(engineSrc, dir)));
    expect(turnPath.length).toBeGreaterThan(5);
    const hits = turnPath.flatMap((file) =>
      collectModuleReferences(parseFile(file))
        .filter((ref) => /memory\/(graph-storage|builtin|kinds)|\/public\.js$/.test(ref.specifier))
        .map((ref) => `${relative(engineSrc, file)} imports ${ref.specifier}`),
    );
    expect(hits).toEqual([]);
    for (const file of turnPath) {
      const source = parseFile(file);
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) expect(GRAPH_NAMES, relative(engineSrc, file)).not.toContain(ts.idText(node));
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });
});
