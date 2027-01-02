// Runs scripts/security-lint.mjs on scratch folders. Every planted line is assembled from fragments at run
// time, as in scan.test.ts, so this file is linted like any other and needs no place in the allow list.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INSTALL_SCRIPTS, lockfileProblems } from '../../scripts/lockfile-check.mjs';
import { gateEntriesInArchive, judge, patternOf, readAllowList, SELF } from '../../scripts/security-lint.mjs';
import { findingsOf, RULE_NAMES, RULES } from '../../scripts/security-rules.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const lint = join(repoRoot, 'scripts/security-lint.mjs');
const TODAY = '2027-01-01';

const D = '-';
const Q = "'";
/** One line per rule that must hit it, built from fragments. */
const planted: Record<string, string[]> = {
  'service-manager': [
    `system${'ctl'} --user enable --now cardea.service`,
    `launch${'ctl'} bootstrap gui/501 agent.plist`,
    `[Ser${'vice'}]`,
    `Wanted${'By'}=default.target`,
    `a Launch${' Agent'} that starts at login`,
    `no${'hup'} cardea start &`,
    `system${'d-run'} --user --collect sh -c true`,
    `const file = 'system${'d/user'}/cardea.service';`,
    `"$d"/containers/system${'d'}/cardea.container`,
  ],
  'shell-startup-file': [`echo 'export PATH' >> "$HOME/.bash${'rc'}"`, `"$HOME/.zsh${'rc'}"`],
  'key-file-path': [
    `cat "$HOME/.s${'sh'}/id_ed${'25519'}.pub"`,
    `${D.repeat(5)}BEGIN OPENSSH PRIV${'ATE'} KEY${D.repeat(5)}`,
  ],
  'secret-store-name': [`join(home, ${Q}secrets${'.env'}${Q})`],
  'pipe-to-shell': [
    `cu${'rl'} -fsSL https://example.com/install | ba${'sh'}`,
    `wg${'et'} -qO- https://example.com/x | s${'h'}`,
  ],
  'dynamic-code': [`ev${'al'}("1 + 1")`, `new Func${'tion'}("return 1")`, `vm.runIn${'NewContext'}(code)`],
  'shell-string': [`spawn(${Q}s${'h'}${Q}, [${Q}-c${Q}, program])`, `{ sh${'ell'}: true }`],
  privilege: [`su${'do'} -n bash install-server`, `user${'add'} --system cardea`],
  'browser-switch': [
    `'--no-sand${'box'}'`,
    `'--remote-debug${'ging-port'}=0'`,
    `'--disable-blink-feat${'ures'}=AutomationControlled'`,
  ],
  'tls-off': [`{ rejectUn${'authorized'}: false }`, `ssh -o StrictHostKey${'Checking'}=no host`],
  'fetch-and-run': [`cu${'rl'} -fsSL https://example.com/tool -o tool\nch${'mod'} +x tool`],
  'encoded-blob': ['QUJD'.repeat(60)],
  'weak-hash': [`createHash(${Q}m${'d5'}${Q})`, `createHmac(${Q}sh${'a1'}${Q}, key)`],
};

/** The planted line number `at` of a rule. */
const line = (rule: string, at = 0): string => planted[rule]?.[at] ?? '';

function scratch(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-security-lint-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
function run(root: string, allow: unknown, ...args: string[]) {
  const file = join(root, 'allow.json');
  writeFileSync(file, JSON.stringify(allow));
  return spawnSync(process.execPath, [lint, '--root', root, '--allow', file, '--today', TODAY, ...args], {
    encoding: 'utf8',
  });
}
const entry = (path: string, rules: string[], more: Record<string, unknown> = {}) => ({
  path,
  rules,
  reason: 'This file is the one reviewed place for it.',
  reviewed: '2026-12-31',
  expires: '2027-06-30',
  ...more,
});
const list = (...entries: unknown[]) => ({ version: 1, entries });

describe('the rule table', () => {
  it('has a planted example for every rule, and every example hits its rule', () => {
    expect(Object.keys(planted).sort()).toEqual([...RULE_NAMES].sort());
    for (const [rule, lines] of Object.entries(planted))
      for (const line of lines)
        expect(
          findingsOf(line).map((one) => one.rule),
          line,
        ).toContain(rule);
  });

  it('does not match the runner nor this test, and the runner leaves out only the rule table itself', () => {
    // The rule table names in plain text what the gate rules look for, so the lint does not read it (SELF).
    expect(SELF).toEqual(['scripts/security-rules.mjs']);
    for (const file of [
      'scripts/security-lint.mjs',
      'scripts/lockfile-check.mjs',
      'test/scripts/security-lint.test.ts',
    ])
      expect(findingsOf(readFileSync(join(repoRoot, file), 'utf8')), file).toEqual([]);
  });

  it('leaves ordinary code alone', () => {
    for (const line of [
      'const medieval = retrieval(interval);',
      "spawn(process.execPath, ['cli.js', 'start'])",
      "createHash('sha256').update(bytes)",
      'chmodSync(file, 0o600)',
      'A service the operator starts by hand.',
      // The name of the service manager alone is the value of a setting, and an identifier is not a behaviour.
      `const kind: ServiceKind = runtime === 'node' ? 'system${'d'}' : 'podman';`,
      `Cardea runs there as a system${'d'} user service.`,
      `const agent = io.launch${'Agent'} ?? launch${'Agent'}Path();`,
      `const sha256 = '${'ab12'.repeat(16)}';`,
    ])
      expect(findingsOf(line), line).toEqual([]);
  });

  it('counts making a file executable only in a file that also downloads', () => {
    const line = `ch${'mod'} +x tool`;
    expect(findingsOf(line)).toEqual([]);
    expect(findingsOf(`const body = await fetch(url);\n${line}`)).toEqual([{ line: 2, rule: 'fetch-and-run' }]);
  });

  it('names each rule once and says what it is about', () => {
    expect(new Set(RULE_NAMES).size).toBe(RULES.length);
    for (const rule of RULES) expect(rule.about.length, rule.rule).toBeGreaterThan(10);
  });
});

describe('scripts/security-lint.mjs', () => {
  it('prints path:line rule for a hit outside the allow list and fails', () => {
    const root = scratch({
      'src/a.ts': `const x = 1;\n${line('privilege')}\n`,
      'src/clean.ts': 'export const ok = true;\n',
    });
    const result = run(root, list());
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split('\n')).toEqual(['src/a.ts:2 privilege']);
    expect(result.stderr).toContain('1 hit(s) outside the allow list');
  });

  it('passes when the file is listed for that rule, by name or by pattern', () => {
    // A download handed to a shell is also what the gate rule of that name finds: the gate rules run here too.
    const files = {
      'src/a.ts': `${line('privilege')}\n`,
      'docs/guide/setup.md': `${line('pipe-to-shell')}\n`,
    };
    const ok = run(
      scratch(files),
      list(entry('src/a.ts', ['privilege']), entry('docs/**', ['pipe-to-shell', 'gate-download-run'])),
    );
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('security-lint: ok');
    // Listed for another rule only: still refused.
    const other = run(
      scratch(files),
      list(entry('src/a.ts', ['tls-off']), entry('docs/**', ['pipe-to-shell', 'gate-download-run'])),
    );
    expect(other.status).toBe(1);
    expect(other.stdout).toContain('src/a.ts:1 privilege');
  });

  it.each([
    ['an expired entry', { expires: '2027-01-01' }, /expired on 2027-01-01/],
    ['a review date in the future', { reviewed: '2027-02-01', expires: '2027-06-30' }, /is in the future/],
    ['an expiry too far away', { reviewed: '2026-06-01', expires: '2027-12-31' }, /more than 370 days/],
    ['no reason', { reason: 'ok' }, /reason must say/],
    ['an unknown rule', { rules: ['privilege', 'made-up'] }, /unknown rule made-up/],
    ['a missing date', { reviewed: undefined }, /reviewed must be a date/],
  ])('refuses %s', (_name, more, message) => {
    const root = scratch({ 'src/a.ts': `${line('privilege')}\n` });
    const result = run(root, list(entry('src/a.ts', ['privilege'], more)));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
  });

  it('refuses an entry that matches no file, and a rule that no longer hits, so the list cannot rot', () => {
    const root = scratch({ 'src/a.ts': `${line('privilege')}\n` });
    const result = run(root, list(entry('src/a.ts', ['privilege', 'tls-off']), entry('src/gone.ts', ['privilege'])));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('allow entry 1 (src/a.ts): tls-off no longer hits there');
    expect(result.stderr).toContain('allow entry 2 (src/gone.ts): matches no tracked file');
  });

  it('reports counts per rule and per folder with --report, and exits 0 whatever it finds', () => {
    const root = scratch({
      'src/a.ts': `${line('privilege')}\n${line('privilege', 1)}\n`,
      'src/b.ts': `${line('tls-off')}\n`,
      'docs/x.md': `${line('privilege')}\n`,
    });
    const result = run(root, list(entry('docs/**', ['privilege'])), '--report');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/privilege\s+2\s+3\s+1\s+2/);
    expect(result.stdout).toMatch(/tls-off\s+1\s+1\s+1\s+1/);
    expect(result.stdout).toMatch(/any rule\s+3\s+2/);
    expect(result.stdout).toMatch(/src\s+2\s+2/);
    expect(result.stdout).toMatch(/docs\s+1\s+0/);
  });

  it('skips lockfiles and files that are not text', () => {
    const root = scratch({
      'package-lock.json': `${line('privilege')}\n`,
      'image.bin': `\0\0${line('privilege')}\n`,
    });
    expect(run(root, list()).status).toBe(0);
  });

  it('refuses unknown options and a missing allow list', () => {
    const root = scratch({ 'a.ts': 'export {};\n' });
    expect(spawnSync(process.execPath, [lint, '--root', root, '--nope'], { encoding: 'utf8' }).status).toBe(2);
    expect(
      spawnSync(process.execPath, [lint, '--root', root, '--allow', join(root, 'none.json')], { encoding: 'utf8' })
        .status,
    ).toBe(2);
  });
});

describe('the allow list helpers', () => {
  it('turns a path pattern into a matcher: * stays in one folder, ** crosses folders', () => {
    expect(patternOf('docs/**').test('docs/a/b.md')).toBe(true);
    expect(patternOf('docs/*.md').test('docs/a/b.md')).toBe(false);
    expect(patternOf('docs/*.md').test('docs/b.md')).toBe(true);
    expect(patternOf('apps/*/src/**/x.ts').test('apps/one/src/a/b/x.ts')).toBe(true);
    expect(patternOf('scripts/install').test('scripts/install-server')).toBe(false);
  });

  it('refuses an entry that lists a gate rule for a file the download archive holds (PANT-4975)', () => {
    const gate = 'gate-drop-service';
    const { entries, problems } = readAllowList(
      JSON.stringify(
        list(entry('test/**', [gate]), entry('apps/*/src/**', ['privilege', gate]), entry('docs/**', ['privilege'])),
      ),
      TODAY,
    );
    expect(problems).toEqual([]);
    const archived = ['README.md', 'apps/one/src/a.ts', 'docs/guide.md'];
    // Tests are not in the archive, so a gate rule may be listed there; a rule of the other kind may be listed anywhere.
    expect(gateEntriesInArchive(entries, archived)).toEqual([
      `allow entry 2 (apps/*/src/**): lists ${gate} but matches apps/one/src/a.ts, which is in the download archive; a gate rule can be allowed only for files the archive leaves out`,
    ]);
  });

  it('takes the first listed entry for a hit, and calls an entry stale only when nothing needs it', () => {
    const { entries, problems } = readAllowList(
      JSON.stringify(list(entry('src/**', ['privilege']), entry('src/a.ts', ['privilege']))),
      TODAY,
    );
    expect(problems).toEqual([]);
    const files = new Map([['src/a.ts', [{ line: 1, rule: 'privilege' }]]]);
    expect(judge(files, entries)).toEqual({ refused: [], stale: [] });
  });
});

describe('the repository itself', () => {
  it('has a sound allow list today, and every entry is still needed', () => {
    const result = spawnSync(process.execPath, [lint], { cwd: repoRoot, encoding: 'utf8' });
    const listProblems = result.stderr
      .split('\n')
      .filter((line) => /^security-lint: (allow entry|the allow list)/.test(line));
    expect(listProblems).toEqual([]);
  });
});

describe('scripts/lockfile-check.mjs', () => {
  const lock = () => JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  it('accepts the committed lockfile', () => {
    expect(lockfileProblems(lock())).toEqual([]);
  });
  it('refuses a package from another host, one without a hash, and an unreviewed install script', () => {
    const changed = lock();
    const names = Object.keys(changed.packages).filter(
      (path) => path.startsWith('node_modules/') && !changed.packages[path].link,
    );
    const [a = '', b = '', c = ''] = names.filter((path) => !changed.packages[path].hasInstallScript);
    changed.packages[a].resolved = 'https://registry.example.com/a.tgz';
    delete changed.packages[b].integrity;
    changed.packages[c].hasInstallScript = true;
    const problems = lockfileProblems(changed);
    expect(problems).toContain(`${a}: resolves outside https://registry.npmjs.org/`);
    expect(problems).toContain(`${b}: has no sha512 integrity hash`);
    expect(problems.some((line) => line.includes('ships an install script and is not in the reviewed list'))).toBe(
      true,
    );
  });
  it('accepts a pinned tarball only at a full commit sha, and only for its own name', () => {
    const changed = lock();
    const pin = changed.packages['node_modules/dostal-tools'];
    expect(pin.resolved).toMatch(/^https:\/\/codeload\.github\.com\/mdostal\/dostal-tools\/tar\.gz\/[0-9a-f]{40}$/);
    pin.resolved = 'https://codeload.github.com/mdostal/dostal-tools/tar.gz/main';
    const other = Object.keys(changed.packages).find(
      (path) =>
        path.startsWith('node_modules/') && path !== 'node_modules/dostal-tools' && !changed.packages[path].link,
    ) as string;
    changed.packages[other].resolved = `https://codeload.github.com/mdostal/dostal-tools/tar.gz/${'a'.repeat(40)}`;
    changed.packages['node_modules/x/node_modules/dostal-tools'] = {
      resolved: `https://codeload.github.com/mdostal/dostal-tools/tar.gz/${'b'.repeat(40)}`,
      integrity: pin.integrity,
    };
    const problems = lockfileProblems(changed);
    expect(problems).toContain('node_modules/dostal-tools: resolves outside https://registry.npmjs.org/');
    expect(problems).toContain(`${other}: resolves outside https://registry.npmjs.org/`);
    expect(problems).toContain(
      'node_modules/x/node_modules/dostal-tools: resolves outside https://registry.npmjs.org/',
    );
  });
  it('refuses a reviewed name that no longer ships a script', () => {
    expect(lockfileProblems(lock(), { ...INSTALL_SCRIPTS, 'left-pad': 'gone' })).toContain(
      'left-pad: is in the reviewed list but no longer ships an install script; remove it',
    );
  });
});
