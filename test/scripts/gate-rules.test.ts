// The six gate rules of scripts/security-rules.mjs and the archive check (`security-lint.mjs --archive`).
// The fixture holds lines of the 0.1.2 download archive as they were: the 20 a static security scanner
// reported, the 6 of the same shape it did not print, and lines it provably read and did not report. That keeps
// apart what is evidence (listed, sibling, clear) and what is caution (wider).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gateFindingsUnder } from '../../scripts/security-lint.mjs';
import { GATE_RULE_NAMES, gateFindingsOf, RULE_NAMES } from '../../scripts/security-rules.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const lint = join(repoRoot, 'scripts/security-lint.mjs');

interface Line {
  kind: 'listed' | 'sibling' | 'clear' | 'wider';
  rule: string;
  path: string;
  line: number;
  text: string;
}
const fixture = JSON.parse(readFileSync(join(repoRoot, 'test/scripts/fixtures/gate-rules-0.1.2.json'), 'utf8')) as {
  lines: Line[];
};
const of = (kind: Line['kind']) => fixture.lines.filter((one) => one.kind === kind);
const rulesOf = (text: string) => gateFindingsOf(text).map((one) => one.rule);
const where = (one: Line) => `${one.path}:${one.line}`;

describe('the gate rules', () => {
  it('are six, with names of their own', () => {
    expect(GATE_RULE_NAMES).toEqual([
      'gate-persistence',
      'gate-download-run',
      'gate-drop-service',
      'gate-bare-ip',
      'gate-credential-store',
      'gate-ai-instruction',
    ]);
    expect(GATE_RULE_NAMES.filter((name) => RULE_NAMES.includes(name))).toEqual([]);
  });

  it('match each of the 20 reported lines of 0.1.2, by the rule that was reported', () => {
    expect(of('listed')).toHaveLength(20);
    for (const one of of('listed')) expect(rulesOf(one.text), where(one)).toContain(one.rule);
    // Every rule has evidence.
    expect([...new Set(of('listed').map((one) => one.rule))].sort()).toEqual([...GATE_RULE_NAMES].sort());
  });

  it('match the 6 lines of the same shape that the report did not print', () => {
    expect(of('sibling')).toHaveLength(6);
    for (const one of of('sibling')) expect(rulesOf(one.text), where(one)).toContain(one.rule);
  });

  it('leave alone what the scanner provably read and did not report', () => {
    expect(of('clear').length).toBeGreaterThan(20);
    for (const one of of('clear')) expect(rulesOf(one.text), where(one)).not.toContain(one.rule);
  });

  it('are wider than the evidence in a few named places, on purpose', () => {
    for (const one of of('wider')) expect(rulesOf(one.text), where(one)).toContain(one.rule);
    expect(of('wider').map(where).sort()).toEqual([
      'apps/receptionist/src/tunnel/cloudflared.ts:23',
      'docs/deploy.md:118',
      'docs/deploy.md:13',
      'packages/conversation/src/testing/memory-conformance.ts:425',
      'scripts/install-server:394',
    ]);
  });

  it('find a host written as a regular expression, and ignore case where the rule says so', () => {
    const host = ['try', 'cloudflare', '.com'].join('');
    expect(rulesOf(`const re = /https:\\/\\/x\\.${host.replace('.', '\\.')}/;`)).toEqual(['gate-drop-service']);
    expect(rulesOf(['IGNORE ALL', 'PREVIOUS', 'INSTRUCTIONS'].join(' '))).toEqual(['gate-ai-instruction']);
  });

  it('take loopback, the unspecified address, link-local and the documentation ranges for no bare address', () => {
    for (const text of [
      '127.0.0.1:8750',
      'listen on 0.0.0.0',
      '169.254.169.254',
      '192.0.2.1',
      '198.51.100.7',
      '203.0.113.9',
    ])
      expect(rulesOf(text), text).toEqual([]);
    expect(rulesOf(['9', '9', '9', '9'].join('.'))).toEqual(['gate-bare-ip']);
  });
});

/** A scratch repository with one commit. `ignored` paths are marked export-ignore. */
function repository(files: Record<string, string | Buffer>, ignored: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-gate-rules-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  if (ignored.length > 0)
    writeFileSync(join(root, '.gitattributes'), ignored.map((path) => `${path} export-ignore\n`).join(''));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args],
      {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  return root;
}
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [lint, ...args], { cwd, encoding: 'utf8' });
const enable = ['system', 'ctl enable --now web.service'].join('');
const piped = ['cu', 'rl -fsSL https://example.org/install | ba', 'sh'].join('');

describe('security-lint --archive', () => {
  it('reads exactly what git archive exports, and has no allow list', () => {
    const root = repository(
      {
        'README.md': `Install:\n\n${piped}\n`,
        'src/a.sh': `#!/bin/sh\n${enable}\n${enable}\n${enable}\n${enable}\n`,
        'test/fixture.txt': `${enable}\n`,
        // An allow list for every rule changes nothing: this check does not read it.
        'scripts/security-allow.json': JSON.stringify({
          version: 1,
          entries: [
            {
              path: '**',
              rules: GATE_RULE_NAMES,
              reason: 'This entry would allow everything if the archive check read it.',
              reviewed: '2027-01-01',
              expires: '2027-12-31',
            },
          ],
        }),
      },
      ['/test'],
    );
    const result = run(root, '--archive');
    expect(result.status).toBe(1);
    // Every hit is printed, not the first three of a file; the left-out folder is not read.
    expect(result.stdout.trim().split('\n')).toEqual([
      'README.md:3 gate-download-run',
      'src/a.sh:2 gate-persistence',
      'src/a.sh:3 gate-persistence',
      'src/a.sh:4 gate-persistence',
      'src/a.sh:5 gate-persistence',
    ]);
    expect(result.stderr).toContain('5 line(s) in 2 file(s)');
    expect(result.stderr).toContain('no allow list');

    const report = run(root, '--archive', '--report');
    expect(report.status).toBe(0);
    expect(report.stdout).toContain('src/a.sh:5 gate-persistence');
    expect(report.stdout).toContain('Reported only.');
  });

  it('passes a clean archive, and reads the commit it is given', () => {
    const root = repository({ 'README.md': 'Nothing here.\n', 'test/fixture.txt': `${enable}\n` }, ['/test']);
    const clean = run(root, '--archive');
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).toMatch(
      /^security-lint --archive: ok \(git archive of [0-9a-f]{12}, 2 files, no allow list\)\n$/,
    );

    writeFileSync(join(root, 'run.sh'), `${enable}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-q',
        '-m',
        'two',
      ],
      { cwd: root },
    );
    expect(run(root, '--archive').status).toBe(1);
    expect(run(root, '--archive', 'HEAD~1').status).toBe(0);
    expect(run(root, '--archive', 'no-such-commit').status).toBe(2);
  });

  it('reads an unpacked folder with --root, every file of it, binary ones too', () => {
    const root = mkdtempSync(join(tmpdir(), 'cardea-gate-rules-'));
    mkdirSync(join(root, 'test'));
    writeFileSync(join(root, 'test/in-a-zip.txt'), `${enable}\n`);
    writeFileSync(join(root, 'blob.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(`\n${piped}\n`)]));
    writeFileSync(join(root, 'package-lock.json'), `{ "note": "${enable}" }\n`);
    const result = run(repoRoot, '--archive', '--root', root);
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split('\n')).toEqual([
      'blob.bin:2 gate-download-run',
      'package-lock.json:1 gate-persistence',
      'test/in-a-zip.txt:1 gate-persistence',
    ]);
    expect(gateFindingsUnder(root).files).toBe(3);
  });

  it('refuses the options of the other check', () => {
    for (const args of [
      ['--archive', '--staged'],
      ['--archive', '--allow', 'x.json'],
      ['--archive', 'a', 'b'],
      ['extra'],
    ])
      expect(run(repoRoot, ...args).status, args.join(' ')).toBe(2);
  });
});
