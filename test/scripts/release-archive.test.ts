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
const LEFT_OUT_FOLDERS =
  /^(?:\.pHive|docs\/research|test|apps\/[^/]+\/test|packages\/[^/]+\/test|apps\/operator-ui\/e2e|apps\/receptionist\/scripts|\.claude|\.vulcan|\.github)\//;
/** Settings and notes for coding agents and contributors, at the top of the repository. */
const LEFT_OUT_NOTES = /^(?:CLAUDE\.md|KICKOFF\.md|hive\.config\.yaml)$/;
/**
 * The scripts a release keeps: what the build runs, what the program reads or runs, and the source of the
 * shipped sound clips. Every other script checks, releases or documents Cardea and is left out.
 */
const KEPT_SCRIPTS =
  /^scripts\/(?:build\.mjs|copy-assets\.mjs|prebuilt\.(?:mjs|d\.mts)|scan-rules\.(?:mjs|d\.mts)|scrub-host-paths\.(?:mjs|d\.mts)|lesson-check\.mjs|live-checks\.(?:mjs|d\.mts)|make-room-sounds\.mjs|live\/.+)$/;
const LEFT_OUT = {
  test: (path: string) =>
    LEFT_OUT_FOLDERS.test(path) ||
    LEFT_OUT_NOTES.test(path) ||
    (path.startsWith('scripts/') && !KEPT_SCRIPTS.test(path)),
};
const KEPT_FROM_PLANNING = /^\.pHive\/brand\/(?:tokens\.json$|logo\/)/;

describe('a release archive (.gitattributes)', () => {
  it('leaves out the planning records, the tests, the research runs and the agent settings', () => {
    const wrongly = [...archived].filter((path) => LEFT_OUT.test(path) && !KEPT_FROM_PLANNING.test(path));
    expect(wrongly).toEqual([]);
    // The rules are not empty words: each kind of left-out folder has files in the repository.
    for (const folder of ['.pHive/epics/', 'docs/research/', 'test/scripts/', 'apps/receptionist/test/', '.claude/'])
      expect(committed.some((path) => path.startsWith(folder))).toBe(true);
  });

  it('leaves out the notes for coding agents and every script that checks or releases Cardea', () => {
    for (const path of [
      'CLAUDE.md',
      'KICKOFF.md',
      'hive.config.yaml',
      '.vulcan/settings.yaml',
      '.github/pull_request_template.md',
      'scripts/verify',
      'scripts/security-rules.mjs',
      'scripts/security-lint.mjs',
      'scripts/security-allow.json',
      'scripts/scan.mjs',
      'scripts/docs-check.mjs',
      'scripts/release-sign.mjs',
      'scripts/container-release.mjs',
      'scripts/container-image.mjs',
      'scripts/site-build.mjs',
      'scripts/live-acceptance',
      'scripts/new-operator',
      'scripts/smoke.mjs',
      'scripts/container-check',
      'scripts/hooks/pre-commit',
      'scripts/acceptance-memory.mjs',
    ]) {
      expect(committed.includes(path), `${path} is in the repository`).toBe(true);
      expect(archived.has(path), `${path} is in the archive`).toBe(false);
    }
    // Exactly the kept scripts are in, so a new script is left out until this list says the program needs it.
    const scripts = [...archived].filter((path) => path.startsWith('scripts/'));
    expect(scripts.filter((path) => !KEPT_SCRIPTS.test(path))).toEqual([]);
    expect(scripts.length).toBeGreaterThan(10);
  });

  it('holds no installer, and names the two a release ships with by SHA-256', () => {
    // The installers are files of each release and live in the companion repository (D263).
    for (const path of ['scripts/install', 'scripts/install-server', 'scripts/install-rehearsal']) {
      expect(committed.includes(path), path).toBe(false);
      expect(archived.has(path), path).toBe(false);
    }
    expect(committed.some((path) => /(?:^|\/)Containerfile$/.test(path))).toBe(false);
    expect(archived.has('release-files.sha256')).toBe(true);
    const lines = readFileSync(join(root, 'release-files.sha256'), 'utf8').split('\n').filter(Boolean);
    expect(lines.map((line) => line.replace(/^[0-9a-f]{64} {2}/, ''))).toEqual(['install', 'install-server']);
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
      'release-files.sha256',
      'scripts/build.mjs',
      'scripts/prebuilt.mjs',
      'scripts/copy-assets.mjs',
      'scripts/scan-rules.mjs',
      'scripts/scrub-host-paths.mjs',
      'scripts/lesson-check.mjs',
      'scripts/live/meet-e2e.mjs',
      'scripts/live-checks.mjs',
      'AGENTS.md',
      'llms.txt',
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
      /^(?:(?:apps|packages)\/[^/]+\/src\/|apps\/operator-ui\/scripts\/|apps\/operator-ui\/vite[^/]*\.ts$|scripts\/(?:build|copy-assets|prebuilt|lesson-check|live-checks)\.mjs$|scripts\/live\/|Dockerfile$)/;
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
    // A kept script that imports a script beside it needs that one in the archive too.
    for (const file of committed.filter((path) => KEPT_SCRIPTS.test(path) && /\.mjs$/.test(path))) {
      for (const [, named] of readFileSync(join(root, file), 'utf8').matchAll(/from '(\.\.?\/[^']+)'/g)) {
        const target = posix.normalize(posix.join(posix.dirname(file), named as string));
        if (!archived.has(target)) broken.push(`${file}: ${named}`);
      }
    }
    expect(broken).toEqual([]);
    expect(seen).toBeGreaterThan(3); // the brand tokens and the logo are read, so the check has something to check
  });
});
