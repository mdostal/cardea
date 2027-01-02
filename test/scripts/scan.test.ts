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
  /** A real-looking operator token: 43 base64url characters, like the ones `cardea init` writes. */
  operatorToken: `Qx7_${'k3Vb9-Lm'.repeat(4)}Rt2pZw8`,
};

/** The operator token key, split so this file never holds it next to a value. */
const TOKEN_KEY = `CARDEA_OPERATOR${'_TOKEN'}`;
const FIXTURE_LIST = 'scripts/scan-fixtures.txt';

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

  it('a planted secrets.env fails the scan, wherever it sits', () => {
    const dir = repo({
      'secrets.env': 'NOTHING=here\n',
      [`apps${S}receptionist${S}instance${S}secrets${DOT}env`]: 'NOTHING=here\n',
      [`apps${S}receptionist${S}instance${S}receptionists${S}studio${S}secrets${DOT}env`]: 'NOTHING=here\n',
    });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual([
      {
        path: `apps${S}receptionist${S}instance${S}receptionists${S}studio${S}secrets${DOT}env`,
        line: 0,
        rule: 'secrets-file',
      },
      {
        path: `apps${S}receptionist${S}instance${S}receptionists${S}studio${S}secrets${DOT}env`,
        line: 0,
        rule: 'instance-home',
      },
      { path: `apps${S}receptionist${S}instance${S}secrets${DOT}env`, line: 0, rule: 'secrets-file' },
      { path: `apps${S}receptionist${S}instance${S}secrets${DOT}env`, line: 0, rule: 'instance-home' },
      { path: 'secrets.env', line: 0, rule: 'secrets-file' },
    ]);
  });

  it('a planted instance.db and other database files fail the scan', () => {
    const dir = repo({
      'instance.db': `SQLite format 3${'\0'.repeat(8)}`,
      [`data${S}receptionist${DOT}db`]: 'text\n',
      [`data${S}cache${DOT}db-wal`]: 'text\n',
      [`data${S}store${DOT}sqlite`]: 'text\n',
    });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual([
      { path: `data${S}cache${DOT}db-wal`, line: 0, rule: 'db-file' },
      { path: `data${S}receptionist${DOT}db`, line: 0, rule: 'db-file' },
      { path: `data${S}store${DOT}sqlite`, line: 0, rule: 'db-file' },
      { path: 'instance.db', line: 0, rule: 'db-file' },
    ]);
  });

  it('any file under a Cardea home layout fails the scan', () => {
    const dir = repo({
      [`instance${S}config${DOT}yaml`]: 'port: 8752\n',
      [`tmp${S}receptionists${S}studio${S}profile${DOT}yaml`]: 'brand: Studio\n',
      // A source directory or file named after the layout, without a slug below it, passes.
      [`src${S}store${S}receptionists${DOT}ts`]: 'export {};\n',
      [`docs${S}instance-home${DOT}md`]: 'clean\n',
    });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual([
      { path: `instance${S}config${DOT}yaml`, line: 0, rule: 'instance-home' },
      { path: `tmp${S}receptionists${S}studio${S}profile${DOT}yaml`, line: 0, rule: 'instance-home' },
    ]);
  });

  it('a test fixture listed in the fixture list passes the file rules', () => {
    const fixture = `test${S}fixtures${S}home${S}instance${S}secrets${DOT}env`;
    const db = `test${S}fixtures${S}home${S}instance${S}instance${DOT}db`;
    const files = {
      [fixture]: `${TOKEN_KEY}=<token>\n`,
      [db]: `SQLite format 3${'\0'.repeat(8)}`,
    };

    expect(hits(scan(repo(files)).stdout).map((hit) => `${hit.path} ${hit.rule}`)).toEqual([
      `${db} db-file`,
      `${db} instance-home`,
      `${fixture} secrets-file`,
      `${fixture} instance-home`,
    ]);

    const listed = scan(repo({ ...files, [FIXTURE_LIST]: `# fixtures\n${fixture}\n${db}\n` }));
    expect(listed.stdout).toBe('');
    expect(listed.status).toBe(0);

    // The list exempts only the exact paths it names.
    const other = `test${S}fixtures${S}home${S}instance${S}receptionists${S}studio${S}secrets${DOT}env`;
    const partial = scan(repo({ ...files, [other]: 'clean\n', [FIXTURE_LIST]: `${fixture}\n${db}\n` }));
    expect(partial.status).toBe(1);
    expect(rulesFor(partial.stdout, other)).toEqual(['secrets-file', 'instance-home']);
  });

  it('a listed fixture still fails the line rules', () => {
    const fixture = `test${S}fixtures${S}home${S}secrets${DOT}env`;
    const dir = repo({
      [fixture]: `${TOKEN_KEY}=${planted.operatorToken}\n`,
      [FIXTURE_LIST]: `${fixture}\n`,
    });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(`${fixture}:1 operator-token\n`);
  });

  it('refuses a fixture list entry outside test/fixtures', () => {
    for (const entry of ['secrets.env', `test${S}fixtures${S}..${S}..${S}secrets${DOT}env`, `apps${S}instance${S}x`]) {
      const result = scan(repo({ 'secrets.env': 'x\n', [FIXTURE_LIST]: `${entry}\n` }));
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/not under test\/fixtures\//);
    }
  });

  it('--staged applies the file rules to the staged paths', () => {
    const dir = repo({ 'README.md': 'clean\n' });
    git(dir, 'commit', '-q', '-m', 'base');
    mkdirSync(join(dir, 'instance'));
    writeFileSync(join(dir, 'instance', 'secrets.env'), 'NOTHING=here\n');
    git(dir, 'add', 'instance');

    const result = scan(dir, ['--staged']);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      `instance${S}secrets${DOT}env:0 secrets-file\ninstance${S}secrets${DOT}env:0 instance-home\n`,
    );
  });

  it('fails a real operator token value and passes obvious placeholders', () => {
    const real = [
      `${TOKEN_KEY}=${planted.operatorToken}`,
      `export ${TOKEN_KEY}="${planted.operatorToken}"`,
      `  ${TOKEN_KEY}: ${planted.operatorToken}`,
      `{ "${TOKEN_KEY}": "${planted.operatorToken}" }`,
      `env ${TOKEN_KEY}=${planted.operatorToken.slice(0, 20)} cardea start`,
    ];
    const placeholders = [
      `${TOKEN_KEY}=`,
      `${TOKEN_KEY}=<token>`,
      `${TOKEN_KEY}=<your-operator-token>`,
      `${TOKEN_KEY}=\${TOKEN}`,
      `${TOKEN_KEY}=$CARDEA_TOKEN_VALUE`,
      `${TOKEN_KEY}=tok`,
      `${TOKEN_KEY}=placeholder`,
      `${TOKEN_KEY}=${'x'.repeat(43)}`,
      `${TOKEN_KEY}=example-operator-token-value`,
      `${TOKEN_KEY}=REDACTED_REDACTED_REDACTED`,
      `const line = '${TOKEN_KEY}=' + token;`,
      `.match(/^${TOKEN_KEY}=(.+)$/m)`,
      `Set ${TOKEN_KEY} in the environment.`,
    ];
    const dir = repo({ 'real.env': `${real.join('\n')}\n`, 'placeholders.md': `${placeholders.join('\n')}\n` });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual(
      real.map((_, index) => ({ path: 'real.env', line: index + 1, rule: 'operator-token' })),
    );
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

  it('leaves out a copy of its rule table only when it is the table byte for byte', () => {
    const table = readFileSync(join(scriptsDir, 'scan-rules.mjs'), 'utf8');
    // The copy the build puts into the program is left out, as the table itself is.
    const packed = scratch('root-table-copy');
    mkdirSync(join(packed, 'dist', 'share'), { recursive: true });
    writeFileSync(join(packed, 'dist', 'share', 'scan-rules.mjs'), table);
    expect(scan(tmpdir(), ['--root', packed])).toMatchObject({ status: 0, stdout: '' });
    // The same text under another name, or other text under that name, is scanned like every file.
    const other = scratch('root-table-other');
    mkdirSync(join(other, 'dist', 'share'), { recursive: true });
    writeFileSync(join(other, 'dist', 'share', 'rules-copy.mjs'), table);
    writeFileSync(join(other, 'dist', 'share', 'scan-rules.mjs'), `${table}// one more line\n`);
    const found = scan(tmpdir(), ['--root', other]);
    expect(found.status).toBe(1);
    const files = new Set(hits(found.stdout).map((hit) => hit.path));
    expect(files).toEqual(new Set(['dist/share/rules-copy.mjs', 'dist/share/scan-rules.mjs']));
  });

  it('--root scans a plain directory without git and catches hits', () => {
    const cleanDir = scratch('root-clean');
    writeFileSync(join(cleanDir, 'notes.md'), 'Hello world\n');
    const clean = scan(tmpdir(), ['--root', cleanDir]);
    expect(clean.status).toBe(0);
    expect(clean.stdout).toBe('');

    const dirtyDir = scratch('root-dirty');
    mkdirSync(join(dirtyDir, 'sub'), { recursive: true });
    writeFileSync(join(dirtyDir, 'sub/leak.txt'), `contact ${planted.email}\n`);
    const dirty = scan(tmpdir(), ['--root', dirtyDir]);
    expect(dirty.status).toBe(1);
    expect(hits(dirty.stdout)).toEqual([{ path: 'sub/leak.txt', line: 1, rule: 'email' }]);
  });

  it('catches raw invisible/BiDi/BOM Unicode characters while allowing escaped forms', () => {
    const raw = [
      `bidi override: a${'\u202e'}b`,
      `bidi isolate: a${'\u2066'}b${'\u2069'}`,
      `rtl mark: a${'\u200f'}b`,
      `arabic letter mark: a${'\u061c'}b`,
      `zero-width space: a${'\u200b'}b`,
      `bom: ${'\ufeff'}hello`,
    ];
    const escaped = [
      String.raw`const STRIPPED = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;`,
      String.raw`const bom = '\uFEFFplaceholder';`,
      String.raw`const zwsp = 'inter\u200Bnal';`,
    ];
    const dir = repo({ 'raw.ts': `${raw.join('\n')}\n`, 'escaped.ts': `${escaped.join('\n')}\n` });

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(hits(result.stdout)).toEqual(
      raw.map((_, index) => ({ path: 'raw.ts', line: index + 1, rule: 'invisible-unicode' })),
    );
  });
});
