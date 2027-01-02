// s31-readme (PANT-3696): a README a stranger understands. Its first screen says what Cardea does, for
// whom, how to install it and where to try it; it names no internal product; a claim whose live check
// has not passed is marked; moved sections live in docs/ and every link works; contributing and
// security reports are linked. Runs scripts/docs-check.mjs on temp copies with one fault planted.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import {
  checkInternalWords,
  checkLinks,
  checkReadmeClaims,
  firstScreen,
  INTERNAL_WORDS,
} from '../../scripts/docs-check.mjs';
import { loadLedger } from '../../scripts/live-checks.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(repoRoot, 'scripts', 'docs-check.mjs');
const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A temp copy of the whole docs tree, the README and what they link to, with every live check open. */
function copyRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-readme-'));
  scratch.push(dir);
  const paths = [
    'README.md',
    'SECURITY.md',
    'CHANGELOG.md',
    'KICKOFF.md',
    'CLAUDE.md',
    'AGENTS.md',
    'LICENSE',
    'answers.example.yaml',
    'release-files.sha256',
    'docs',
    'skills',
    'packages/conversation/README.md',
    '.pHive/CONTEXT.md',
    '.pHive/project-profile.yaml',
  ];
  for (const path of paths) {
    const from = join(repoRoot, path);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(from, join(dir, path), { recursive: true });
  }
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

describe('the README first screen', () => {
  const screen = firstScreen(readme);

  it('says what Cardea does, for whom, how to install it and where to try it', () => {
    expect(readme.startsWith('# Cardea\n')).toBe(true);
    expect(screen).toMatch(/AI receptionist/);
    expect(screen).toMatch(/It is for /);
    // Download, read, run: the one form given. No line pipes a download into a shell.
    const steps = screen.indexOf(
      'curl -fsSLO https://github.com/mdostal/cardea/releases/download/v0.1.3/install\nbash install',
    );
    expect(steps).toBeGreaterThan(-1);
    expect(screen).not.toMatch(/curl[^\n|]*\|\s*(?:ba)?sh\b/);
    expect(screen).toContain('## Try it in your browser');
    expect(screen).toContain('docs/demo.md');
    // It ends before the developer part.
    expect(screen).not.toContain('npm ci');
  });

  it('names no internal product anywhere in the README', () => {
    expect(checkInternalWords(repoRoot)).toEqual([]);
    for (const word of ['Pantheon', 'Rolodex', 'Mnemosyne', 'Portunus', 'Heimdall', 'Janus', 'Multica']) {
      expect(INTERNAL_WORDS).toContain(word);
    }
  });

  it('marks every claim whose live check has not passed', () => {
    expect(checkReadmeClaims(repoRoot)).toEqual([]);
  });

  it('has no broken link', () => {
    expect(checkLinks(repoRoot)).toEqual([]);
  });

  it('keeps one short paragraph on where the name comes from', () => {
    const [, rest = ''] = readme.split('\n## Where the name comes from\n');
    const body = rest.split('\n## ')[0]?.trim() ?? '';
    expect(body).toMatch(/hinge/);
    expect(body.split(/\n\s*\n/)).toHaveLength(1);
  });
});

describe('docs-check on the README', () => {
  it('passes on an intact copy', () => {
    const run = spawnSync(process.execPath, [script, copyRepo()], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it('fails on an internal word and names the line and the word', () => {
    const dir = copyRepo();
    edit(dir, 'README.md', (text) => `${text}\nIt also talks to Mnemosyne.\n`);
    const lines = readFileSync(join(dir, 'README.md'), 'utf8').split('\n').length - 1;
    const run = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`internal word: README.md:${lines}: "Mnemosyne"`);
  });

  it('catches a ticket id from the private tracker', () => {
    const dir = copyRepo();
    edit(dir, 'README.md', (text) => `${text}\nSee PANT-1234.\n`);
    expect(checkInternalWords(dir).join('\n')).toContain('"PANT-1234"');
  });

  it('fails on an unmarked claim in the first screen and passes once it is marked', () => {
    const dir = copyRepo();
    const claim = 'Cardea answers phone calls and forwards them.';
    edit(dir, 'README.md', (text) =>
      text.replace('\n## Try it in your browser\n', `\n${claim}\n\n## Try it in your browser\n`),
    );
    const problems = checkReadmeClaims(dir);
    expect(problems.join('\n')).toContain('first-receptionist-acceptance');
    expect(problems.join('\n')).toContain('README.md:');

    edit(dir, 'README.md', (text) => text.replace(claim, `${claim.slice(0, -1)} (not proven live).`));
    expect(checkReadmeClaims(dir)).toEqual([]);
  });

  it('fails on a link to a missing file or a missing heading', () => {
    const dir = copyRepo();
    edit(
      dir,
      'README.md',
      (text) => `${text}\nSee [gone](docs/gone.md) and [nowhere](docs/demo.md#no-such-heading).\n`,
    );
    const problems = checkLinks(dir);
    expect(problems.join('\n')).toContain('README.md: broken link "docs/gone.md"');
    expect(problems.join('\n')).toContain('README.md: broken link "docs/demo.md#no-such-heading"');
  });

  it('fails when a link inside a design page breaks', () => {
    const dir = copyRepo();
    edit(dir, 'docs/deep-dive/00-preface.md', (text) => `${text}\nSee [gone](gone.md).\n`);
    expect(checkLinks(dir).join('\n')).toContain('docs/deep-dive/00-preface.md: broken link "gone.md"');
  });

  it('fails when the README stops linking the contributing guide or the security policy', () => {
    for (const link of ['docs/contributing.md', 'SECURITY.md']) {
      const dir = copyRepo();
      edit(dir, 'README.md', (text) => text.replaceAll(link, 'docs/demo.md'));
      const run = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
      expect(run.status, link).toBe(1);
      expect(run.stderr).toContain(`missing "${link}"`);
    }
  });
});

describe('the moved sections', () => {
  it('stay out of the README, and the design pages name no system of the maintainer', () => {
    for (const heading of ['## The original vision', '## The problem she solves', '## Service contract'])
      expect(readme).not.toContain(heading);
    for (const file of ['00-preface.md', '02-decisions-and-open-questions.md']) {
      const page = readFileSync(join(repoRoot, 'docs/deep-dive', file), 'utf8');
      for (const word of INTERNAL_WORDS) expect(page, `${file}: ${word}`).not.toMatch(new RegExp(`\\b${word}\\b`, 'i'));
    }
  });

  it('SECURITY.md says how to report a fault privately', () => {
    const policy = readFileSync(join(repoRoot, 'SECURITY.md'), 'utf8');
    expect(policy).toMatch(/Report a vulnerability/);
    expect(policy).toMatch(/not .*public issue/i);
  });
});
