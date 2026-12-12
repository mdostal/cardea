// ui-translation, cross-cutting: nothing from this story is reachable from the public listener.
// Translations are operator data (`translation.ready`, `reply.translated`) and the translator is a
// model call: the modules the public listener is built from (`src/public/`, `src/http/public*`)
// must not reach `src/translation/` or `src/adapters/translation/`, directly or through another module.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

function publicFiles(src: string): string[] {
  const files: string[] = [];
  const publicDir = join(src, 'public');
  if (existsSync(publicDir)) files.push(...listSourceFiles(publicDir));
  const httpDir = join(src, 'http');
  if (existsSync(httpDir)) {
    files.push(
      ...listSourceFiles(httpDir).filter((f) => (relative(httpDir, f).split(sep)[0] ?? '').startsWith('public')),
    );
  }
  return files;
}

/** The `.ts` file a relative specifier names (`./x.js` → `./x.ts`, `./dir` → `./dir/index.ts`). */
function sourceOf(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    join(base, 'index.ts'),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

/** Paths from a public module to a translation module, following relative imports. */
function translationReach(src: string): string[] {
  const forbidden = [join(src, 'translation'), join(src, 'adapters', 'translation')];
  const inside = (file: string) => forbidden.some((dir) => file === dir || file.startsWith(`${dir}${sep}`));
  const findings: string[] = [];
  const seen = new Set<string>();
  const queue = publicFiles(src).map((file) => ({ file, path: [relative(src, file)] }));
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next || seen.has(next.file)) continue;
    seen.add(next.file);
    for (const ref of collectModuleReferences(parseFile(next.file))) {
      if (!ref.specifier.startsWith('.')) continue;
      const target = sourceOf(next.file, ref.specifier) ?? resolve(dirname(next.file), ref.specifier);
      const path = [...next.path, relative(src, target)];
      if (inside(target)) findings.push(path.join(' -> '));
      else if (/\.tsx?$/.test(target) && existsSync(target)) queue.push({ file: target, path });
    }
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-translation-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  for (const [path, contents] of Object.entries({
    'translation/index.ts': 'export const t = 1;\n',
    'adapters/translation/llm/adapter.ts': 'export const a = 1;\n',
    ...files,
  })) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), contents);
  }
  return src;
}

describe('translation and the public listener', () => {
  it('nothing from this story is reachable from the public listener', () => {
    expect(translationReach(appSrc)).toEqual([]);
  });

  it.each([
    [{ 'public/mount.ts': "import { t } from '../translation/index.js';\n" }],
    [{ 'http/public.ts': "export * from '../adapters/translation/llm/adapter.js';\n" }],
    [{ 'public/lazy.ts': "export const load = () => import('../translation/index.js');\n" }],
    [
      {
        'public/mount.ts': "import { h } from '../shared/helper.js';\n",
        'shared/helper.ts': "export { t as h } from '../translation/index.js';\n",
      },
    ],
  ])('rejects a planted path to translation (%#)', (files) => {
    expect(translationReach(planted(files))).toHaveLength(1);
  });

  it('accepts a public module that reaches elsewhere', () => {
    const src = planted({
      'public/mount.ts': "import { h } from '../shared/helper.js';\n",
      'shared/helper.ts': 'export const h = 1;\n',
    });
    expect(translationReach(src)).toEqual([]);
  });
});
