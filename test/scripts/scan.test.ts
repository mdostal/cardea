// Runs scripts/scan.mjs inside scratch git repositories. Every planted value is
// assembled from fragments at run time, so this file never trips the scan of
// the repository itself (the scan has no allowlist).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const scriptsDir = join(repoRoot, 'scripts');
const passDir = join(repoRoot, 'test/fixtures/scan/pass');

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  CARDEA_SCAN_DENYLIST: '',
};

const S = '/';
const AT = '@';
const DOT = '.';

/** Planted values, built from fragments so no literal sits in this file. */
const planted = {
  email: `jane${DOT}doe${AT}acme-mail${DOT}net`,
  calendar: `https:${S}${S}calendar${DOT}google${DOT}com${S}calendar${S}ical${S}abc123${S}private-deadbeef${S}basic${DOT}ics`,
  webcal: `web${'cal'}:${S}${S}calendars${DOT}acme-mail${DOT}net${S}team`,
  token: `s${'k'}-ant-api03-${'A1b2C3d4'.repeat(5)}`,
  githubToken: `gh${'p'}_${'Z9y8X7w6'.repeat(5)}`,
  awsKey: `AK${'IA'}${'ABCDEFGH'.repeat(2)}`,
  privateKey: `${'-'.repeat(5)}BEGIN ${'OPENSSH'} PRIVATE KEY${'-'.repeat(5)}`,
  ipUrl: `http:${S}${S}10${DOT}20${DOT}30${DOT}40:8080${S}status`,
  tailnetUrl: `https:${S}${S}box${DOT}tail1234${DOT}ts${DOT}net${S}`,
  tailnetBare: `ssh box${DOT}tail1234${DOT}ts${DOT}net`,
  hostPath: `${S}Users${S}jane${S}project${S}notes.md`,
  mntPath: `${S}mnt${S}data${S}records.db`,
  denyEntry: `acme${'corp'}-internal`,
};

/** One planted path per generic path rule, and the rule expected to catch it. */
const genericPaths: Array<{ name: string; value: string; rule: string }> = [
  { name: 'srv root', value: `${S}srv${S}cardea${S}data`, rule: 'abs-path' },
  { name: 'mnt root', value: `${S}mnt${S}backup${S}x`, rule: 'abs-path' },
  { name: 'var-home root', value: `${S}var${S}home${S}jane${S}x`, rule: 'host-path' },
  { name: 'home root', value: `${S}home${S}jane${S}x`, rule: 'host-path' },
  { name: 'Users root', value: `${S}Users${S}jane${S}x`, rule: 'host-path' },
  { name: 'tilde-slash', value: `~${S}code${S}cardea`, rule: 'host-path' },
  { name: 'drive letter (backslash)', value: `C:${'\\'}work${'\\'}cardea`, rule: 'abs-path' },
  { name: 'drive letter (slash)', value: `D:${S}work${S}cardea`, rule: 'abs-path' },
];

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

function scratch(prefix: string) {
  return mkdtempSync(join(tmpdir(), `cardea-scan-${prefix}-`));
}

/** A scratch git repository with `files` tracked (added to the index). */
function repo(files: Record<string, string>) {
  const dir = scratch('repo');
  git(dir, 'init', '-q', '-b', 'dev');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, 'add', '-A');
  return dir;
}

function scan(cwd: string, args: string[] = [], env: Record<string, string> = {}, tools = scriptsDir) {
  const result = spawnSync(process.execPath, [join(tools, 'scan.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...gitEnv, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Parses "path:line rule" output lines. */
function hits(stdout: string) {
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match = /^(.+):(\d+) (\S+)$/.exec(line);
      if (!match) throw new Error(`unexpected scan output line: ${line}`);
      return { path: match[1], line: Number(match[2]), rule: match[3] };
    });
}

function rulesFor(stdout: string, path: string) {
  return hits(stdout)
    .filter((hit) => hit.path === path)
    .map((hit) => hit.rule);
}

function denylistOutside(entries: string[]) {
  const file = join(scratch('deny'), 'denylist.txt');
  writeFileSync(file, `# private names, one per line\n${entries.join('\n')}\n`);
  return file;
}

describe('scripts/scan.mjs', () => {
  it('each planted value fails and placeholders pass', () => {
    const deny = denylistOutside([planted.denyEntry]);
    const dir = repo({
      'email.md': `Write to ${planted.email} for access.\n`,
      'calendar.md': `Feed: ${planted.calendar}\n`,
      'token.ts': `const key = '${planted.token}';\n`,
      'host.md': `Notes live in ${planted.hostPath}\n`,
      'mnt.md': `Backups: ${planted.mntPath}\n`,
      'deny.md': `Owner: ${planted.denyEntry.toUpperCase()} team\n`,
      'placeholders.md': [
        `a${AT}example${DOT}com`,
        `b${AT}example${DOT}org`,
        `c${AT}mail${DOT}cardea${DOT}test`,
        `https:${S}${S}example${DOT}com${S}feed${DOT}ics`,
        `https:${S}${S}cal${DOT}example${DOT}org${S}x`,
        `http:${S}${S}cardea${DOT}test:8752${S}health`,
        '',
      ].join('\n'),
    });

    const result = scan(dir, ['--denylist', deny]);

    expect(result.status).toBe(1);
    expect(rulesFor(result.stdout, 'email.md')).toEqual(['email']);
    expect(rulesFor(result.stdout, 'calendar.md')).toEqual(['calendar-url']);
    expect(rulesFor(result.stdout, 'token.ts')).toEqual(['token-prefix']);
    expect(rulesFor(result.stdout, 'host.md')).toEqual(['host-path']);
    expect(rulesFor(result.stdout, 'mnt.md')).toEqual(['abs-path']);
    expect(rulesFor(result.stdout, 'deny.md')).toEqual(['denylist']);
    expect(rulesFor(result.stdout, 'placeholders.md')).toEqual([]);
    expect(hits(result.stdout).find((hit) => hit.path === 'email.md')).toEqual({
      path: 'email.md',
      line: 1,
      rule: 'email',
    });
  });

  it('exits 0 on a clean repository', () => {
    const dir = repo({ 'README.md': `Mail ${'ops'}${AT}example${DOT}org.\n` });
    const result = scan(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  it.each(genericPaths)('each generic path rule is covered: $name -> $rule', ({ value, rule }) => {
    const dir = repo({ 'paths.md': `See ${value} for details.\n` });
    const result = scan(dir);
    expect(result.status).toBe(1);
    expect(rulesFor(result.stdout, 'paths.md')).toEqual([rule]);
  });

  it("each generic path rule is covered: a root from the scrub's prefix table -> host-path", () => {
    // A scratch copy of the scan next to a stand-in scrub script whose prefix table names one host root.
    const tools = scratch('tools');
    copyFileSync(join(scriptsDir, 'scan.mjs'), join(tools, 'scan.mjs'));
    copyFileSync(join(scriptsDir, 'scan-rules.mjs'), join(tools, 'scan-rules.mjs'));
    const root = `${S}opt${S}acme-host`;
    writeFileSync(
      join(tools, 'scrub-host-paths.mjs'),
      `export const PREFIX_TABLE = [{ from: ${JSON.stringify(root)}, to: '<host-root>' }];\n`,
    );
    const dir = repo({ 'paths.md': `Data in ${root}${S}cardea${S}data\nAlso opt${S}acme-host${S}x\n` });

    const result = scan(dir, [], {}, tools);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual([{ path: 'paths.md', line: 1, rule: 'host-path' }]);
    // Without the table the same root is not a generic prefix.
    expect(scan(dir).status).toBe(0);
  });

  it('path rules match only at a path root', () => {
    const relative = repo({
      'notes.md': [
        `apps${S}receptionist${S}src${S}home${S}resolve${DOT}ts`,
        `docs${S}notes-mnt${DOT}md`,
        `src${S}srv${S}index${DOT}ts and build${S}Users${S}list${DOT}ts and pkg~${S}x`,
        `https:${S}${S}example${DOT}com${S}home${S}page`,
        '',
      ].join('\n'),
    });
    expect(scan(relative).status).toBe(0);

    const anchored = [
      `${S}home${S}receptionist${S}src`,
      `"${S}mnt${S}notes"`,
      `path=${S}srv${S}x`,
      `(${S}Users${S}x)`,
      `\`~${S}x\``,
      `key:${S}home${S}x`,
    ];
    const dir = repo({ 'roots.md': `${anchored.join('\n')}\n` });
    const result = scan(dir);
    expect(result.status).toBe(1);
    expect(hits(result.stdout).map((hit) => hit.line)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('catches token, calendar and host variants', () => {
    const dir = repo({
      'variants.md': [
        planted.githubToken,
        planted.awsKey,
        planted.privateKey,
        planted.webcal,
        planted.ipUrl,
        planted.tailnetUrl,
        planted.tailnetBare,
        '',
      ].join('\n'),
    });
    const result = scan(dir);
    expect(result.status).toBe(1);
    expect(hits(result.stdout).map((hit) => `${hit.line} ${hit.rule}`)).toEqual([
      '1 token-prefix',
      '2 token-prefix',
      '3 token-prefix',
      '4 calendar-url',
      '5 url-host',
      '6 url-host',
      '7 url-host',
    ]);
  });

  it('denylist must be outside the repo', () => {
    const dir = repo({ 'README.md': 'clean\n' });
    writeFileSync(join(dir, 'deny.txt'), `${planted.denyEntry}\n`);
    for (const result of [
      scan(dir, ['--denylist', join(dir, 'deny.txt')]),
      scan(dir, [], { CARDEA_SCAN_DENYLIST: join(dir, 'deny.txt') }),
    ]) {
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/outside the repository/);
      expect(result.stderr).not.toContain(planted.denyEntry);
    }
  });

  it('denylist entries are never printed', () => {
    const deny = denylistOutside([planted.denyEntry]);
    const dir = repo({ 'team.md': `intro\nOwned by ${planted.denyEntry}.\n` });

    for (const result of [scan(dir, ['--denylist', deny]), scan(dir, [], { CARDEA_SCAN_DENYLIST: deny })]) {
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('team.md:2 denylist\n');
      expect(`${result.stdout}${result.stderr}`).not.toContain(planted.denyEntry);
    }
  });

  it('--staged scans only the staged content', () => {
    const dir = repo({ 'committed.md': `${planted.email}\n` });
    git(dir, 'commit', '-q', '-m', 'base');
    writeFileSync(join(dir, 'staged.md'), `clean\n${planted.hostPath}\n`);
    git(dir, 'add', 'staged.md');
    // The working copy is clean again, but the index still holds the host path.
    writeFileSync(join(dir, 'staged.md'), 'clean\n');

    const result = scan(dir, ['--staged']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('staged.md:2 host-path\n');
  });

  it('repository passes with no allowlist', () => {
    // The scan of this repository itself, with no denylist: every tracked file is clean.
    const result = scan(repoRoot);
    expect(result.stdout).toBe('');
    expect(result.status).toBe(0);
  });

  it("the scan's own files and the pass fixtures are clean", () => {
    const files: Record<string, string> = {};
    const read = (path: string) => readFileSync(path, 'utf8');
    files['scripts/scan.mjs'] = read(join(scriptsDir, 'scan.mjs'));
    files['scripts/scan-rules.mjs'] = read(join(scriptsDir, 'scan-rules.mjs'));
    files['test/scripts/scan.test.ts'] = read(fileURLToPath(import.meta.url));
    for (const name of readdirSync(passDir)) {
      files[`test/fixtures/scan/pass/${name}`] = read(join(passDir, name));
    }
    expect(Object.keys(files).length).toBeGreaterThan(3);

    const result = scan(repo(files));

    expect(result.stdout).toBe('');
    expect(result.status).toBe(0);
  });
});
