// Follows relative imports through a source tree, for the boundary tests that ask what a module can
// reach and not only what it names. Like the other scans it reads syntax: it is lint, not a sandbox.
import { existsSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { collectModuleReferences, type ModuleReference, parseFile } from '../../../../test/support/source-scan.js';

export function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export const isRelativeSpecifier = (specifier: string) => specifier.startsWith('./') || specifier.startsWith('../');

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** The path a relative specifier points at, without its extension: `../store/sqlite.js` gives `<dir>/store/sqlite`. */
export function targetOf(file: string, specifier: string): string {
  const target = resolve(dirname(file), specifier);
  return ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'].includes(extname(target))
    ? target.slice(0, -extname(target).length)
    : target;
}

/** The source file behind a relative specifier, when there is one. */
export function sourceFileOf(file: string, specifier: string): string | undefined {
  const bare = targetOf(file, specifier);
  for (const candidate of [
    `${bare}.ts`,
    `${bare}.tsx`,
    `${bare}.mts`,
    join(bare, 'index.ts'),
    resolve(dirname(file), specifier),
  ]) {
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

export interface ReachedReference extends ModuleReference {
  /** The file that holds the reference. */
  file: string;
  /** The files leading to it from a root, root first; a root's own reference has a chain of one. */
  chain: string[];
}

/**
 * Every module reference in `roots` and in every file under `src` they reach through relative
 * imports, each with the chain of files that leads to it.
 */
export function reachedReferences(src: string, roots: readonly string[]): ReachedReference[] {
  const refs: ReachedReference[] = [];
  const seen = new Set<string>();
  const queue = roots.map((file) => ({ file, chain: [file] }));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next.file)) continue;
    seen.add(next.file);
    for (const ref of collectModuleReferences(parseFile(next.file))) {
      refs.push({ ...ref, file: next.file, chain: next.chain });
      if (!isRelativeSpecifier(ref.specifier)) continue;
      const target = sourceFileOf(next.file, ref.specifier);
      if (target !== undefined && inside(src, target)) queue.push({ file: target, chain: [...next.chain, target] });
    }
  }
  return refs;
}

/** `http/public.ts:12 ../store/sqlite.js`, with ` via <root>` when the reference is not in a root. */
export function describeReference(src: string, ref: ReachedReference): string {
  const via = ref.chain.length > 1 ? ` via ${relative(src, ref.chain[0] as string)}` : '';
  return `${relative(src, ref.file)}:${ref.line} ${ref.specifier}${via}`;
}
