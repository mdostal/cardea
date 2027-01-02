// B1.7 (f1-docs-reconcile): the required safety statements stay in the docs that carry them and the
// stale strings stay out of the newcomer docs. Runs scripts/docs-check.mjs on the repository and on
// temp copies of the checked documents with one statement removed or one stale string planted.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { stringify } from 'yaml';
import { checkInstallAddresses } from '../../scripts/docs-check.mjs';
import { loadLedger } from '../../scripts/live-checks.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(repoRoot, 'scripts', 'docs-check.mjs');

/** Every document docs-check reads (the files it requires statements in, the stale-string scope and the README's link targets). */
const CHECKED = [
  'README.md',
  'SECURITY.md',
  'CHANGELOG.md',
  'KICKOFF.md',
  'CLAUDE.md',
  'AGENTS.md',
  'answers.example.yaml',
  'release-files.sha256',
  // All of docs/: the README links many of these, and docs-check follows every link (PANT-3696).
  'docs',
  'skills',
  'packages/conversation/README.md',
  '.pHive/CONTEXT.md',
  '.pHive/project-profile.yaml',
];

/** The required statements of B1.7 and the file that must carry each. */
const REQUIRED: Array<{ file: string; statement: string }> = [
  { file: 'README.md', statement: 'not secure erase' },
  { file: 'README.md', statement: 'unencrypted at rest' },
  { file: 'README.md', statement: 'trusted in-process code' },
  { file: 'README.md', statement: 'no dynamic loading' },
  { file: 'packages/conversation/README.md', statement: 'lint, not a sandbox' },
  { file: 'docs/contributing.md', statement: 'bypassable' },
  {
    file: 'docs/control-surfaces.md',
    statement: "a stdio mcp client acts with the operator's own authority; it is the operator",
  },
  {
    file: 'docs/control-surfaces.md',
    statement: 'reference the header file, never paste the token',
  },
  { file: 'docs/research/company-assistant.md', statement: '## Threats and controls' },
  { file: 'docs/research/company-assistant.md', statement: '## Stories for a later epic' },
];

/** The stale strings, split so this file never reads as stale itself. */
const STALE = [`Postgres${'-'}ready`, `queued to ${'tack'} into`];

/** Where a planted stale string must be caught. */
const STALE_SCOPE = [
  'README.md',
  'KICKOFF.md',
  'CLAUDE.md',
  'docs/deep-dive/01-architecture-and-contracts.md',
  'docs/deep-dive/03-oss-voice-telephony-and-cost-model.md',
  '.pHive/CONTEXT.md',
  '.pHive/project-profile.yaml',
];

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function docsCheck(root?: string): { status: number | null; stdout: string; stderr: string } {
  const args = root === undefined ? [script] : [script, root];
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** A fresh temp copy of every checked document. */
function copyDocs(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-docs-check-'));
  scratch.push(dir);
  for (const path of CHECKED) {
    const from = join(repoRoot, path);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(from, join(dir, path), { recursive: true });
  }
  // Make the negative cases repeatable when live evidence lands.
  const ledger = loadLedger(dir);
  if (!ledger) throw new Error('Missing live checks');
  const notRun = { status: 'not_run', date: null, evidence: null, commit: undefined, measurements: undefined };
  for (const check of ledger.checks) Object.assign(check, notRun);
  writeFileSync(join(dir, 'docs/live-checks.yaml'), stringify(ledger));
  return dir;
}

function edit(dir: string, path: string, change: (text: string) => string): void {
  const file = join(dir, path);
  writeFileSync(file, change(readFileSync(file, 'utf8')));
}

/** Removes every occurrence of `phrase`, whatever its case. */
function without(phrase: string): (text: string) => string {
  const pattern = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi');
  return (text) => text.replace(pattern, '');
}

describe('docs-check', () => {
  it('required statements present, stale strings absent', () => {
    // The repository itself passes.
    const repo = docsCheck();
    expect(repo.stderr).toBe('');
    expect(repo.status).toBe(0);

    // So does an untouched copy of the checked documents.
    const intact = docsCheck(copyDocs());
    expect(intact.stderr).toBe('');
    expect(intact.status).toBe(0);

    // Each required statement, removed from the file that carries it, fails and is named.
    for (const { file, statement } of REQUIRED) {
      const dir = copyDocs();
      edit(dir, file, without(statement));
      const run = docsCheck(dir);
      expect(run.status, `${file} without "${statement}"`).toBe(1);
      expect(run.stderr).toContain(file);
      expect(run.stderr).toContain(`"${statement}"`);
    }

    // Each stale string, planted in each file of the scope, fails and is named.
    for (const file of STALE_SCOPE) {
      for (const stale of STALE) {
        const dir = copyDocs();
        edit(dir, file, (text) => `${text}\nThe store is ${stale} for now.\n`);
        const run = docsCheck(dir);
        expect(run.status, `${file} with "${stale}"`).toBe(1);
        expect(run.stderr).toContain(file);
        expect(run.stderr.toLowerCase()).toContain(`"${stale.toLowerCase()}"`);
      }
    }
  });

  it('reads the security statements only inside the README "Security notes" section', () => {
    const dir = copyDocs();
    edit(dir, 'README.md', (text) => text.replace(/^## Security notes$/m, '## Security remarks'));
    const run = docsCheck(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('README.md: missing heading "Security notes"');
  });

  it('a stale string in a new deep-dive file is caught', () => {
    const dir = copyDocs();
    writeFileSync(join(dir, 'docs', 'deep-dive', '09-new.md'), `# New\n\n${STALE[0]} schema.\n`);
    const run = docsCheck(dir);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('docs/deep-dive/09-new.md');
  });

  it('planning history under .pHive/epics and .pHive/planning is not checked', () => {
    const dir = copyDocs();
    for (const sub of ['epics', 'planning']) {
      mkdirSync(join(dir, '.pHive', sub), { recursive: true });
      writeFileSync(join(dir, '.pHive', sub, 'old.md'), `${STALE[0]} and ${STALE[1]}.\n`);
    }
    const run = docsCheck(dir);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it('handoff has its required sections', () => {
    const headings = [
      'What the next epic builds',
      'What it can rely on',
      'What it must not assume',
      'Three suites before contracts',
      'Dockerfile notes',
      'Voice runtime and recording notes',
    ];
    for (const heading of headings) {
      const dir = copyDocs();
      edit(dir, 'docs/handoff-epic-2.md', (text) =>
        text.replace(new RegExp(`^(#{1,6}) ${heading}$`, 'm'), `$1 ${heading} (renamed)`),
      );
      const run = docsCheck(dir);
      expect(run.status, `docs/handoff-epic-2.md without "${heading}"`).toBe(1);
      expect(run.stderr).toContain(`docs/handoff-epic-2.md: missing heading "${heading}"`);
    }
  });

  it('release notes that promise a behaviour whose live check has not passed fail unless marked "not proven live"', () => {
    const dir = copyDocs();
    writeFileSync(join(dir, 'CHANGELOG.md'), '## 0.1.0\n\n- Cardea answers phone calls and forwards them.\n');
    const claimed = docsCheck(dir);
    expect(claimed.status).toBe(1);
    expect(claimed.stderr).toContain('CHANGELOG.md:3');
    expect(claimed.stderr).toContain('first-receptionist-acceptance');

    // The same item, marked, passes; so do notes that claim nothing live.
    writeFileSync(
      join(dir, 'CHANGELOG.md'),
      '## 0.1.0\n\n- Cardea answers phone calls and forwards them (not proven live).\n\n- Docs fixes.\n',
    );
    expect(docsCheck(dir).stderr).toBe('');

    // Notes under docs/release-notes/ are read too.
    mkdirSync(join(dir, 'docs/release-notes'), { recursive: true });
    writeFileSync(join(dir, 'docs/release-notes/0.1.0.md'), 'Install the app on your phone as a PWA.\n');
    const pwa = docsCheck(dir);
    expect(pwa.status).toBe(1);
    expect(pwa.stderr).toContain('pwa-on-a-phone');
  });

  it('requires evidence for wrapped claims and accepts a recorded pass', () => {
    const dir = copyDocs();
    writeFileSync(join(dir, 'CHANGELOG.md'), '- Move to your own\n  server.\n');
    expect(docsCheck(dir).stderr).toContain('s11-09-own-server');
    const ledger = loadLedger(dir);
    const check = ledger?.checks.find((entry) => entry.id === 's11-09-own-server');
    if (!check) throw new Error('Missing own-server check');
    Object.assign(check, { status: 'passed', date: '2026-02-30', evidence: 'test run' });
    const file = join(dir, 'docs/live-checks.yaml');
    writeFileSync(file, stringify(ledger));
    expect(docsCheck(dir).status).toBe(1);
    check.date = '2026-12-16';
    writeFileSync(file, stringify(ledger));
    expect(docsCheck(dir).status).toBe(0);
    rmSync(file);
    expect(docsCheck(dir).stderr).toContain('live-checks.yaml: file is missing');
  });

  it('a malformed ledger fails: a passed check needs a date and evidence, and no required check may go', () => {
    const dir = copyDocs();
    edit(dir, 'docs/live-checks.yaml', (text) => text.replace('status: not_run', 'status: passed'));
    const passed = docsCheck(dir);
    expect(passed.status).toBe(1);
    expect(passed.stderr).toContain('passed needs the date of the run');
    expect(passed.stderr).toContain('passed needs evidence');

    const fresh = copyDocs();
    edit(fresh, 'docs/live-checks.yaml', (text) => text.replace('id: pwa-on-a-phone', 'id: pwa-somewhere'));
    const dropped = docsCheck(fresh);
    expect(dropped.status).toBe(1);
    expect(dropped.stderr).toContain('pwa-on-a-phone: required check is missing');
  });
});

it('rejects scratch commands in nested operator guides but permits scratch output', () => {
  const root = copyDocs();
  const dir = join(root, 'docs', 'research', 'nested');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'guide.md'),
    'node scripts/demo.mjs --out "$SCRATCH/results"\nRun `node "$SCRATCH/install.mjs"`\ncd /tmp/example\n',
  );
  const result = docsCheck(root);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('scratch command in docs/research/nested/guide.md:2');
  expect(result.stderr).toContain('guide.md:3');
  expect(result.stderr).not.toContain('guide.md:1');
});

describe('install addresses (PANT-4975)', () => {
  const made: string[] = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });
  const tree = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), 'cardea-install-address-'));
    made.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  };
  const at = (version: string, name = 'install') =>
    `curl -fsSLO https://github.com/mdostal/cardea/releases/download/v${version}/${name}\n`;

  it('every address of an installer names the version of the checkout', () => {
    const root = tree({
      'package.json': JSON.stringify({ version: '1.2.3' }),
      'README.md': `Install:\n${at('1.2.3')}`,
      'docs/install-server.md': at('1.2.2', 'install-server'),
      'docs/release-notes/1.2.3.md': at('1.2.4'),
      // History, and another kind of file of a release, are left alone.
      'docs/release-notes/1.2.2.md': at('1.2.2'),
      'CHANGELOG.md': at('1.2.2'),
      'docs/mac.md': 'https://github.com/mdostal/cardea/releases/download/v1.0.0/Install-Cardea-1.0.0.zip\n',
    });
    expect(checkInstallAddresses(root)).toEqual([
      'docs/install-server.md:1 gives the installer of 1.2.2, but this checkout is 1.2.3',
      'docs/release-notes/1.2.3.md:1 gives the installer of 1.2.4, but this checkout is 1.2.3',
    ]);
  });

  it('holds for this repository', () => {
    expect(checkInstallAddresses()).toEqual([]);
  });
});
