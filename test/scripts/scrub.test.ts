// Runs scripts/scrub-host-paths.mjs and scripts/hooks/pre-commit inside scratch
// git repositories. Every planted host path is assembled at run time from the
// prefix table and fragments, so this file holds no literal host path and
// passes the scan of the repository (which has no allowlist).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { hostRoots, PREFIX_TABLE, prefixPattern, scrubText } from '../../scripts/scrub-host-paths.mjs';

// A root of no real computer, so that the test has one wherever it runs.
vi.hoisted(() => {
  process.env.CARDEA_HOST_ROOTS = '/examplehost';
});

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptsDir = join(repoRoot, 'scripts');
const S = '/';

const gitEnv = {
  ...process.env,
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  CARDEA_SCAN_DENYLIST: '',
};

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

function scratch(prefix: string) {
  return mkdtempSync(join(tmpdir(), `cardea-scrub-${prefix}-`));
}

/** A scratch git repository with `files` written and added to the index. */
function repo(files: Record<string, string>) {
  const dir = scratch('repo');
  git(dir, 'init', '-q', '-b', 'dev');
  write(dir, files);
  git(dir, 'add', '-A');
  return dir;
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function read(dir: string, path: string) {
  return readFileSync(join(dir, path), 'utf8');
}

function scrub(cwd: string, args: string[] = []) {
  const result = spawnSync(process.execPath, [join(scriptsDir, 'scrub-host-paths.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    env: gitEnv,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('scripts/scrub-host-paths.mjs', () => {
  it('has a prefix table whose placeholders the scrub leaves alone', () => {
    expect(PREFIX_TABLE.length).toBeGreaterThan(0);
    for (const { from, to } of PREFIX_TABLE) {
      expect(from.startsWith(S)).toBe(true);
      expect(scrubText(to)).toBe(to);
      expect(scrubText(from)).toBe(to);
    }
  });

  it('names no computer: the root comes from where the checkout lies, and from CARDEA_HOST_ROOTS', () => {
    expect(hostRoots('/bigdisk/code/cardea/scripts/')).toEqual(['/bigdisk']);
    for (const dir of ['home', 'Users', 'opt', 'var', 'workspace', 'cardea', 'app'])
      expect(hostRoots(`/${dir}/someone/cardea/scripts/`)).toEqual([]);
    expect(hostRoots('C:\\code\\cardea\\scripts\\')).toEqual([]);
    expect(hostRoots('/opt/cardea/scripts/', '/bigdisk/:/srv2/files:not-a-path::')).toEqual([
      '/bigdisk',
      '/srv2/files',
    ]);
    expect(hostRoots('/bigdisk/x/', '/bigdisk')).toEqual(['/bigdisk']);
  });

  it('maps known prefixes, is idempotent and --check fails on a planted path', () => {
    const files: Record<string, string> = {};
    const expected: Record<string, string> = {};
    PREFIX_TABLE.forEach(({ from, to }, index) => {
      // Rewritten: the root at a path root, in prose, code, quotes, HTML and YAML.
      const before = [
        `Scratch lives under \`${from}${S}scratch${S}cardea${S}\`.`,
        `${from}${S}code${S}cardea is the checkout`,
        `target_codebase: ${from}${S}code${S}cardea`,
        `<code>${from}${S}scratch${S}tmp</code> and "${from}" and nothing outside ${from}.`,
        // Left alone: a longer name, a path segment elsewhere, a relative path.
        `<!-- ${from}-gate --> and x${from}${S}y and docs${from}${S}z`,
        'An unrelated line stays exactly as it was.',
        '',
      ].join('\n');
      const after = [
        `Scratch lives under \`${to}${S}scratch${S}cardea${S}\`.`,
        `${to}${S}code${S}cardea is the checkout`,
        `target_codebase: ${to}${S}code${S}cardea`,
        `<code>${to}${S}scratch${S}tmp</code> and "${to}" and nothing outside ${to}.`,
        `<!-- ${from}-gate --> and x${from}${S}y and docs${from}${S}z`,
        'An unrelated line stays exactly as it was.',
        '',
      ].join('\n');
      files[`.pHive/notes-${index}.md`] = before;
      expected[`.pHive/notes-${index}.md`] = after;
    });
    files['docs/clean.md'] = 'Nothing to rewrite here.\n';
    expected['docs/clean.md'] = files['docs/clean.md'];
    const dir = repo(files);

    const check = scrub(dir, ['--check']);
    expect(check.status).toBe(1);
    expect(check.stdout.split('\n').filter(Boolean).sort()).toEqual(
      Object.keys(files)
        .filter((path) => path.startsWith('.pHive/'))
        .sort(),
    );
    // --check rewrites nothing.
    for (const [path, content] of Object.entries(files)) expect(read(dir, path)).toBe(content);

    const first = scrub(dir);
    expect(first.status).toBe(0);
    for (const [path, content] of Object.entries(expected)) expect(read(dir, path)).toBe(content);

    const second = scrub(dir);
    expect(second.status).toBe(0);
    expect(second.stdout).toBe('');
    for (const [path, content] of Object.entries(expected)) expect(read(dir, path)).toBe(content);
    expect(scrub(dir, ['--check'])).toMatchObject({ status: 0, stdout: '' });

    // A newly planted path fails --check, with or without file arguments.
    const [{ from }] = PREFIX_TABLE as [{ from: string; to: string }];
    write(dir, { 'docs/planted.md': `See ${from}${S}scratch${S}x\n` });
    git(dir, 'add', 'docs/planted.md');
    expect(scrub(dir, ['--check'])).toMatchObject({ status: 1, stdout: 'docs/planted.md\n' });
    expect(scrub(dir, ['--check', 'docs/planted.md', 'docs/clean.md'])).toMatchObject({
      status: 1,
      stdout: 'docs/planted.md\n',
    });
    expect(scrub(join(dir, 'docs'), ['--check', 'clean.md'])).toMatchObject({ status: 0, stdout: '' });
  });

  it('never writes outside the repository and never follows a symlink', () => {
    const [{ from }] = PREFIX_TABLE as [{ from: string; to: string }];
    const outside = join(scratch('outside'), 'notes.md');
    const planted = `See ${from}${S}scratch${S}x\n`;
    writeFileSync(outside, planted);
    const dir = repo({ 'README.md': 'clean\n' });
    symlinkSync(outside, join(dir, 'link.md'));
    git(dir, 'add', 'link.md');

    const refused = scrub(dir, [outside]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/outside the repository/);
    expect(scrub(dir, ['--check', `..${S}..${S}${outside}`]).status).toBe(2);

    expect(scrub(dir).status).toBe(0);
    expect(scrub(dir, ['link.md']).status).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe(planted);
  });

  it('pre-commit check refuses a staged host path', () => {
    const [{ from }] = PREFIX_TABLE as [{ from: string; to: string }];
    const dir = repo({ 'README.md': 'clean\n' });
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'config', 'core.hooksPath', join(scriptsDir, 'hooks'));
    const commit = () => spawnSync('git', ['commit', '-q', '-m', 'try'], { cwd: dir, env: gitEnv, encoding: 'utf8' });

    // A new .pHive/ file with a prefix-table host path is refused.
    write(dir, { '.pHive/epics/new/notes.md': `Scratch: ${from}${S}scratch${S}cardea${S}\n` });
    git(dir, 'add', '.pHive');
    const refused = commit();
    expect(refused.status).not.toBe(0);
    // git sends hook output to stderr.
    expect(`${refused.stdout}${refused.stderr}`).toContain('.pHive/epics/new/notes.md');
    expect(refused.stderr).toMatch(/commit refused/i);
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1');

    // A staged hit of a generic rule is refused too.
    git(dir, 'rm', '-q', '--cached', '.pHive/epics/new/notes.md');
    write(dir, { '.pHive/epics/new/notes.md': `Notes: ${S}home${S}jane${S}x\n` });
    git(dir, 'add', '.pHive');
    expect(commit().status).not.toBe(0);
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1');

    // A clean file whose name holds shell syntax is committed and never run.
    git(dir, 'rm', '-q', '--cached', '.pHive/epics/new/notes.md');
    const odd = '$(touch pwned) `touch pwned2`; --check.md';
    write(dir, { [odd]: 'clean\n' });
    git(dir, 'add', '--', odd);
    const accepted = commit();
    expect(accepted.stderr).toBe('');
    expect(accepted.status).toBe(0);
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('2');
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
    expect(existsSync(join(dir, 'pwned2'))).toBe(false);
  });

  it('pre-commit check refuses a staged sensitive line in a file that is not listed for it', () => {
    const dir = repo({ 'README.md': 'clean\n' });
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'config', 'core.hooksPath', join(scriptsDir, 'hooks'));
    const commit = () => spawnSync('git', ['commit', '-q', '-m', 'try'], { cwd: dir, env: gitEnv, encoding: 'utf8' });

    // The scratch repository has no allow list, so no file is listed for any rule.
    write(dir, { 'src/start.ts': "export const line = 'sudo -n bash install-server';\n" });
    git(dir, 'add', '-A');
    const refused = commit();
    expect(refused.status).not.toBe(0);
    expect(`${refused.stdout}${refused.stderr}`).toContain('src/start.ts:1 privilege');
    expect(refused.stderr).toMatch(/not listed for it.*commit refused/is);
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1');

    // Listed in the staged allow list, with a reason and dates, the same line is committed.
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const entry = {
      path: 'src/start.ts',
      rules: ['privilege'],
      reason: 'The one reviewed place for this line in the test.',
      reviewed: day(0),
      expires: day(30),
    };
    write(dir, { 'scripts/security-allow.json': JSON.stringify({ version: 1, entries: [entry] }) });
    git(dir, 'add', '-A');
    const accepted = commit();
    expect(accepted.status).toBe(0);
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('2');
  });

  it('hooks:install sets core.hooksPath to scripts/hooks', () => {
    const dir = repo({});
    copyFileSync(join(repoRoot, 'package.json'), join(dir, 'package.json'));
    const npm = join(dirname(process.execPath), 'npm');
    const result = spawnSync(existsSync(npm) ? npm : 'npm', ['run', '--silent', 'hooks:install'], {
      cwd: dir,
      env: gitEnv,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(git(dir, 'config', 'core.hooksPath')).toBe('scripts/hooks');
  });

  it('CLAUDE.md scratch line points to the global instructions', () => {
    const lines = readFileSync(join(repoRoot, 'CLAUDE.md'), 'utf8').split('\n');
    const scratchLines = lines.filter((line) => /agent scratch/i.test(line));
    expect(scratchLines).toHaveLength(1);
    const [line] = scratchLines as [string];
    expect(line).toMatch(/outside the repository/);
    expect(line).toMatch(/operator's global instructions/);
    expect(scrubText(line)).toBe(line);
    for (const { to } of PREFIX_TABLE) expect(line).not.toContain(to);
  });
});

// B1.11: the scrub commit is mechanical. Every file it changes equals the
// scrub of that file in the commit's parent, so each changed line differs from
// its original only inside a prefix-table match. Skipped where the history does
// not hold the commit (a shallow or exported copy).
const SCRUB_SUBJECT = 'Apply the host-path scrub to the repository';

function scrubCommit() {
  try {
    const sha = execFileSync('git', ['log', '--format=%H', '-n', '1', `--grep=^${SCRUB_SUBJECT}`, 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return sha === '' ? undefined : sha;
  } catch {
    return undefined;
  }
}

const scrubSha = scrubCommit();

describe.skipIf(scrubSha === undefined)('the scrub commit', () => {
  it('only rewrites prefix-table matches', () => {
    const sha = scrubSha as string;
    const show = (rev: string) =>
      execFileSync('git', ['show', rev], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const changes = execFileSync('git', ['diff-tree', '--no-commit-id', '-r', '--name-status', `${sha}^`, sha], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t') as [string, string]);
    expect(changes.length).toBeGreaterThan(0);
    for (const [status, path] of changes) {
      expect(`${status} ${path}`).toBe(`M ${path}`);
      const before = show(`${sha}^:${path}`);
      const after = show(`${sha}:${path}`);
      expect(after, path).not.toBe(before);
      // The placeholder of that day stands where the same root stood before.
      const placeholder = /\$[A-Z]+_ROOT/.exec(after)?.[0] ?? '';
      const root = /^\/[\w-]+/.exec(before.slice(after.indexOf(placeholder)))?.[0] ?? '';
      expect(root, path).not.toBe('');
      expect(after, path).toBe(before.replace(prefixPattern(root, 'g'), () => placeholder));
    }
  });
});
