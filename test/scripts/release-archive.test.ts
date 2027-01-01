// What a release archive holds (.gitattributes). `git archive` of HEAD is listed with the working copy's
// attribute file, as scripts/release-sign.mjs and GitHub's branch archives would pack it. Two halves: the
// folders that are left out really are, and everything the build or the program reads is still in.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const BIG = 1 << 30;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, maxBuffer: BIG });

const archived = new Set(
  execFileSync('tar', ['-t'], {
    input: git('archive', '--worktree-attributes', '--format=tar', 'HEAD'),
    maxBuffer: BIG,
  })
    .toString('utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.endsWith('/')),
);
const committed = git('ls-tree', '-r', '--name-only', '-z', 'HEAD').toString('utf8').split('\0').filter(Boolean);
const inArchive = (path: string) => archived.has(path) || [...archived].some((one) => one.startsWith(`${path}/`));

/** Folders a release leaves out. The planning folder keeps the two things the build reads. */
const LEFT_OUT =
  /^(?:\.pHive|docs\/research|test|apps\/[^/]+\/test|packages\/[^/]+\/test|apps\/operator-ui\/e2e|\.claude)\//;
const KEPT_FROM_PLANNING = /^\.pHive\/brand\/(?:tokens\.json$|logo\/)/;

describe('a release archive (.gitattributes)', () => {
  it('leaves out the planning records, the tests, the research runs and the agent settings', () => {
    const wrongly = [...archived].filter((path) => LEFT_OUT.test(path) && !KEPT_FROM_PLANNING.test(path));
    expect(wrongly).toEqual([]);
    // The rules are not empty words: each kind of left-out folder has files in the repository.
    for (const folder of ['.pHive/epics/', 'docs/research/', 'test/scripts/', 'apps/receptionist/test/', '.claude/'])
      expect(committed.some((path) => path.startsWith(folder))).toBe(true);
  });

  it('holds every other committed file', () => {
    const missing = committed.filter(
      (path) => !archived.has(path) && !(LEFT_OUT.test(path) && !KEPT_FROM_PLANNING.test(path)),
    );
    expect(missing).toEqual([]);
  });

  it('holds what an install needs', () => {
    for (const path of [
      'package.json',
      'package-lock.json',
      '.npmrc',
      'LICENSE',
      'README.md',
      'SECURITY.md',
      'CHANGELOG.md',
      'answers.example.yaml',
      'scripts/install',
      'scripts/install-server',
      'scripts/copy-assets.mjs',
      'docs/security/what-cardea-changes.md',
      '.pHive/brand/tokens.json',
      '.pHive/brand/logo/doorway-voice.svg',
      '.pHive/brand/logo/doorway-voice-on-dark.svg',
    ])
      expect(archived.has(path), path).toBe(true);
    expect([...archived].some((path) => /^release-keys\/.+\.pem$/.test(path))).toBe(true);
  });

  it('is not read from a left-out folder by the product or its build', () => {
    // Every line of product code and of the build scripts that names a left-out folder, comments aside, must
    // name a path that is in the archive. The one exception is the test pack, which is off unless
    // CARDEA_TEST_PACK is set and runs from a clone (docs/testing/test-pack.md).
    const EXCEPTIONS = new Set(['apps/receptionist/test/support/pack-voice.mjs']);
    const READERS =
      /^(?:(?:apps|packages)\/[^/]+\/src\/|apps\/operator-ui\/scripts\/|apps\/operator-ui\/vite[^/]*\.ts$|scripts\/(?:build|copy-assets|prebuilt|site-build|release-sign)\.mjs$|scripts\/install(?:-server)?$|Dockerfile$)/;
    const NAMED = /(?:\.\.\/)+(?:test|e2e)\/[\w@./-]+|(?:\.\.\/)*(?:\.pHive|docs\/research)\/[\w@./-]*/g;
    const COMMENT = /^\s*(?:\/\/|\/?\*|#)/;
    const broken: string[] = [];
    let seen = 0;
    for (const file of committed.filter((path) => READERS.test(path) && archived.has(path))) {
      let text: string;
      try {
        text = readFileSync(join(root, file), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (COMMENT.test(line)) continue;
        for (const [named] of line.matchAll(NAMED)) {
          seen += 1;
          const target = named.startsWith('../')
            ? posix.normalize(posix.join(posix.dirname(file), named))
            : posix.normalize(named);
          const path = target.replace(/[./]+$/, '');
          if (!inArchive(path) && !EXCEPTIONS.has(path)) broken.push(`${file}: ${named}`);
        }
      }
    }
    expect(broken).toEqual([]);
    expect(seen).toBeGreaterThan(3); // the brand tokens and the logo are read, so the check has something to check
  });
});
