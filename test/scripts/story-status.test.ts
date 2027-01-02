// PANT-2783: runs scripts/story-status.mjs as docs-check does, against scratch git repositories under
// TMPDIR whose history has real pull-request merges, and against this repository.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/story-status.mjs', import.meta.url));
const docsCheck = fileURLToPath(new URL('../../scripts/docs-check.mjs', import.meta.url));

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repo, env: gitEnv });
}

function write(repo: string, path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

/** Commits `files` on a branch and merges it the way GitHub does ("Merge pull request #n from owner/branch"). */
function mergePullRequest(repo: string, n: number, branch: string, files: Record<string, string>): void {
  git(repo, 'checkout', '-q', '-b', branch);
  for (const [path, text] of Object.entries(files)) write(repo, path, text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `work on ${branch}`);
  git(repo, 'checkout', '-q', 'dev');
  git(repo, 'merge', '-q', '--no-ff', branch, '-m', `Merge pull request #${n} from owner/${branch}`);
}

const EPIC = 'name: cardea-x\ntitle: An epic\nstatus: in_progress\n';

function story(id: string, fields: string): string {
  return `id: ${id}\nepic: cardea-x\ntitle: A story\n${fields}`;
}

/** A repository on dev where PANT-1 merged by pull request, with a done story that proves it. */
function repository(): string {
  const repo = mkdtempSync(join(tmpdir(), 'cardea-story-status-'));
  scratch.push(repo);
  git(repo, 'init', '-q', '-b', 'dev');
  write(repo, '.pHive/epics/cardea-x/epic.yaml', EPIC);
  write(repo, 'README.md', 'scratch\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  mergePullRequest(repo, 1, 'pant-1-greeting', {
    'test/greeting.test.ts': '// proves the greeting\n',
    '.pHive/epics/cardea-x/stories/x-greeting.yaml': story(
      'x-greeting',
      'status: done\nticket: PANT-1\nproof:\n- test/greeting.test.ts\nacceptance_criteria:\n- "Test: greeting.test.ts"\n',
    ),
  });
  return repo;
}

function run(root: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('story-status', () => {
  it('passes when every merged ticket has a done story that names a test that exists', () => {
    const result = run(repository());
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1 merged ticket(s) accounted for');
  });

  it('fails when an epic says done while a story says pending', () => {
    const repo = repository();
    write(repo, '.pHive/epics/cardea-x/stories/x-later.yaml', story('x-later', 'status: pending\nticket: PANT-2\n'));
    write(repo, '.pHive/epics/cardea-x/epic.yaml', EPIC.replace('in_progress', 'done'));
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.pHive/epics/cardea-x/epic.yaml: says done while x-later.yaml says pending');
  });

  it('fails when an epic says planned while a story is done', () => {
    const repo = repository();
    write(repo, '.pHive/epics/cardea-x/epic.yaml', EPIC.replace('in_progress', 'planned'));
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('epic.yaml: says planned while some of its stories are done');
  });

  it('fails when a merged ticket has no story file, and passes once the ledger lists it', () => {
    const repo = repository();
    mergePullRequest(repo, 2, 'pant-3-flaky-timeout', { 'test/greeting.test.ts': '// proves the greeting, slower\n' });
    // A ticket named in a commit scope counts as merged as well.
    write(repo, 'notes.md', 'a fix\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'fix(PANT-4): a fix');
    // A docs commit only plans it.
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'docs(PANT-6): a plan');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'plan(PANT-6): the same plan, changed');

    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PANT-3 has merged but has no story file');
    expect(result.stderr).toContain('PANT-4 has merged but has no story file');
    expect(result.stderr).not.toContain('PANT-6');

    write(
      repo,
      '.pHive/tickets.yaml',
      'tickets:\n  PANT-3:\n    kind: test\n    why: timeout only\n  PANT-4:\n    kind: fix\n    why: a fix\n',
    );
    expect(run(repo)).toMatchObject({ status: 0, stderr: '' });

    // A feature cannot hide in the ledger, and a ledger entry needs a reason.
    write(
      repo,
      '.pHive/tickets.yaml',
      'tickets:\n  PANT-3:\n    kind: feature\n    why: x\n  PANT-4:\n    kind: fix\n',
    );
    const ledger = run(repo);
    expect(ledger.status).toBe(1);
    expect(ledger.stderr).toContain('PANT-3: kind must be one of');
    expect(ledger.stderr).toContain('PANT-4: no why');
  });

  it('counts the ticket of the checked-out branch, so a pull request fails before it merges', () => {
    const repo = repository();
    git(repo, 'checkout', '-q', '-b', 'pant-5-new-feature');
    write(repo, 'src/feature.ts', '// a feature\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'PANT-5: a feature without a story');
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PANT-5 has merged but has no story file');

    write(
      repo,
      '.pHive/epics/cardea-x/stories/x-feature.yaml',
      story('x-feature', 'status: done\nticket: PANT-5\nproof:\n- test/greeting.test.ts\n'),
    );
    expect(run(repo)).toMatchObject({ status: 0, stderr: '' });
  });

  it('fails when a story still says pending although its ticket merged', () => {
    const repo = repository();
    write(
      repo,
      '.pHive/epics/cardea-x/stories/x-greeting.yaml',
      story('x-greeting', 'status: pending\nticket: PANT-1\n'),
    );
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('x-greeting.yaml: says pending although PANT-1 has merged');
  });

  it('lets a merged story stay open for a live check nobody has passed yet, and no longer than that', () => {
    const repo = repository();
    const open = (fields: string) =>
      write(repo, '.pHive/epics/cardea-x/stories/x-greeting.yaml', story('x-greeting', `ticket: PANT-1\n${fields}`));
    const check = (status: string, ticket = 'PANT-1') =>
      write(
        repo,
        'docs/live-checks.yaml',
        `checks:\n  - id: greeting-live\n    tickets: [${ticket}]\n    status: ${status}\n`,
      );
    check('not_run');
    open('status: in_review\nwaits_for: greeting-live\n');
    const waiting = run(repo);
    expect(waiting).toMatchObject({ status: 0, stderr: '' });
    expect(waiting.stdout).toContain(
      'x-greeting.yaml waits for the live check greeting-live, which nobody has run yet',
    );
    // An honest failure can be written down, and is said loudly. A check of another ticket proves nothing here.
    check('failed');
    const failed = run(repo);
    expect(failed).toMatchObject({ status: 0, stderr: '' });
    expect(failed.stdout).toContain('x-greeting.yaml: its live check greeting-live FAILED');
    check('not_run', 'PANT-2');
    expect(run(repo).stderr).toContain('waits for greeting-live, which does not name its ticket');
    check('not_run');
    // Only a story that is built can wait for its check.
    open('status: pending\nwaits_for: greeting-live\n');
    expect(run(repo).stderr).toContain('x-greeting.yaml: says pending although PANT-1 has merged');
    open('status: in_review\nwaits_for: another-check\n');
    expect(run(repo).stderr).toContain('waits for "another-check", which is not in docs/live-checks.yaml');
    open('status: in_review\nwaits_for: greeting-live\n');
    check('passed');
    expect(run(repo).stderr).toContain('waits for greeting-live, which has passed');
    open('status: done\nwaits_for: greeting-live\nproof:\n- test/greeting.test.ts\n');
    check('not_run');
    expect(run(repo).stderr).toContain('says done but waits for greeting-live, which has not passed');
    check('failed');
    expect(run(repo).stderr).toContain('says done but waits for greeting-live, which has not passed');
  });

  it('fails when a done story names a test file that does not exist', () => {
    const repo = repository();
    write(
      repo,
      '.pHive/epics/cardea-x/stories/x-greeting.yaml',
      story(
        'x-greeting',
        'status: done\nticket: PANT-1\nproof:\n- test/greeting.test.ts\n- test/farewell.test.ts\nacceptance_criteria:\n- "Test: `apps/x/test/missing.test.ts`"\n',
      ),
    );
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('x-greeting.yaml: proof "test/farewell.test.ts" does not exist');
    expect(result.stderr).toContain('x-greeting.yaml: names test "apps/x/test/missing.test.ts", which does not exist');
  });

  it('takes a proof in the cardea-ops repository as written, and still checks the ones in this checkout', () => {
    const repo = repository();
    const body = (proof: string, text: string) =>
      story('x-greeting', `status: done\nticket: PANT-1\nproof:\n${proof}acceptance_criteria:\n- "${text}"\n`);
    write(
      repo,
      '.pHive/epics/cardea-x/stories/x-greeting.yaml',
      body('- cardea-ops:test/scripts/bundle.test.ts\n', 'Test: `cardea-ops:test/scripts/bundle.test.ts`'),
    );
    expect(run(repo).status).toBe(0);
    // The same names without the mark are files of this checkout, and they are not there.
    write(
      repo,
      '.pHive/epics/cardea-x/stories/x-greeting.yaml',
      body('- test/scripts/bundle.test.ts\n', 'Test: `test/scripts/bundle.test.ts`'),
    );
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('x-greeting.yaml: proof "test/scripts/bundle.test.ts" does not exist');
    // The mark alone names nothing.
    write(repo, '.pHive/epics/cardea-x/stories/x-greeting.yaml', body('- "cardea-ops:"\n', 'none'));
    expect(run(repo).stderr).toContain('x-greeting.yaml: proof "cardea-ops:" does not exist');
  });

  it('fails when a done story names no proving test, or a dropped story gives no reason', () => {
    const repo = repository();
    write(repo, '.pHive/epics/cardea-x/stories/x-greeting.yaml', story('x-greeting', 'status: done\nticket: PANT-1\n'));
    write(repo, '.pHive/epics/cardea-x/stories/x-gone.yaml', story('x-gone', 'status: dropped\n'));
    const result = run(repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('x-greeting.yaml: done but names no proving test under "proof"');
    expect(result.stderr).toContain('x-gone.yaml: dropped but gives no reason');
  });

  it('this repository passes, on its own and as part of docs-check', () => {
    const own = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(own.stderr).toBe('');
    expect(own.status).toBe(0);
    const docs = spawnSync(process.execPath, [docsCheck], { encoding: 'utf8' });
    expect(docs.stderr).toBe('');
    expect(docs.status).toBe(0);
    expect(docs.stdout).toContain('stories match what merged');
  });
});
