// The register of files that may start another program. Three things must say the same: the code (which
// files import node:child_process), biome.json (the files for which the restricted import is switched off)
// and docs/security/what-cardea-changes.md (what each product file starts, and when).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const STARTS_A_PROGRAM = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?child_process['"]/;
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FOLDERS = ['test/**', 'apps/*/test/**', 'packages/*/test/**', 'apps/operator-ui/e2e/**'];
const inTestFolder = (path: string) =>
  /^(?:test|apps\/[^/]+\/test|packages\/[^/]+\/test|apps\/operator-ui\/e2e)\//.test(path);

interface Override {
  includes: string[];
  linter?: { rules?: { style?: { noRestrictedImports?: string } } };
}
const biome = JSON.parse(read('biome.json')) as {
  linter: { rules: { style: { noRestrictedImports: { level: string; options: { paths: Record<string, string> } } } } };
  overrides: Override[];
};
const listed = biome.overrides
  .filter((one) => one.linter?.rules?.style?.noRestrictedImports === 'off')
  .flatMap((one) => one.includes);
const listedFiles = listed.filter((path) => !path.includes('*')).sort();

const starters = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 })
  .toString('utf8')
  .split('\0')
  .filter((path) => CODE.test(path) && !inTestFolder(path))
  .filter((path) => {
    try {
      return STARTS_A_PROGRAM.test(read(path));
    } catch {
      return false; // tracked, and gone from the working copy
    }
  })
  .sort();

describe('the register of files that may start another program', () => {
  it('refuses the import as an error, with and without the node: prefix', () => {
    const rule = biome.linter.rules.style.noRestrictedImports;
    expect(rule.level).toBe('error');
    expect(Object.keys(rule.options.paths).sort()).toEqual(['child_process', 'node:child_process']);
  });

  it('lists by name exactly the files outside the test folders that start a program', () => {
    // A file missing from the list fails `npm run lint` too; a listed file that starts nothing any more is
    // caught only here, and must come off the list.
    expect(listedFiles).toEqual(starters);
  });

  it('exempts no folder but the test folders', () => {
    expect(listed.filter((path) => path.includes('*')).sort()).toEqual([...TEST_FOLDERS].sort());
  });

  it('says on the operator page what each product file starts', () => {
    const page = read('docs/security/what-cardea-changes.md');
    const rows = [...page.matchAll(/^\| `([^`]+\.ts)` \| [^|]+ \| [^|]+ \|$/gm)].map(
      (row) => `apps/receptionist/src/${row[1]}`,
    );
    const product = starters.filter((path) => /^(?:apps|packages)\/[^/]+\/src\//.test(path));
    expect(rows.sort()).toEqual(product);
    expect(page).toContain(`from the ${spelled(product.length)} files below`);
  });
});

function spelled(count: number): string {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
  const more = ['twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  return [...words, ...more][count] ?? String(count);
}
