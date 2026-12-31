// Pantheon's full lane schedules every command. Only scripts/verify should run tests there.
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { parse } from 'yaml';

const { suites, force_all: shared } = parse(readFileSync('.vulcan/settings.yaml', 'utf8')).test_policy;
const base = process.env.CARDEA_TEST_BASE || 'origin/dev';
const selected = process.argv[2];
const heavy = Object.entries(suites).filter(([name, suite]) => suite.release_only && name !== 'verify');
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
const vitest = (...args) => run(process.execPath, 'node_modules/vitest/vitest.mjs', 'run', ...args);

function main() {
  if (process.env.PANTHEON_RUN_LOCK_HELD === 'full') {
    console.log(`${selected} covered by scripts/verify in the full lane`);
    return;
  }
  if (selected === 'engine') return vitest('--project', 'engine');

  const changed = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const hits = (paths) => changed.some((file) => paths.some((glob) => matchesGlob(file, glob)));
  // The test paths in each heavy suite are also its Vitest filters. Keep them out of ordinary runs.
  const tests = (suite) => suite.paths.filter((path) => path.includes('/test/') || path.startsWith('test/'));
  const exclude = heavy.flatMap(([, suite]) =>
    tests(suite).flatMap((path) => ['--exclude', `**/${path.replace('apps/receptionist/', '')}`]),
  );
  if (selected === 'root') return vitest('--project', 'root', ...exclude);
  if (selected === 'application' || selected === 'operator-ui') {
    if (selected === 'operator-ui')
      execFileSync(process.execPath, ['scripts/tokens.mjs'], { cwd: 'apps/operator-ui', stdio: 'inherit' });
    const force = hits([
      ...shared,
      '.vulcan/**',
      'package.json',
      'package-lock.json',
      '**/schema.*',
      '**/migrations/**',
    ]);
    return vitest('--project', selected, ...exclude, ...(force ? [] : ['--changed', base, '--passWithNoTests']));
  }

  // release_only is unconditional in Pantheon, even on direct edits. Route those PRs here.
  const groups = heavy.filter(([name, suite]) => (selected === 'targeted' ? hits(suite.paths) : selected === name));
  if (!groups.length) {
    if (selected !== 'targeted') throw new Error(`Unknown test suite ${selected}`);
    return;
  }
  console.log('Targeted suites:', groups.map(([name]) => name).join(', '));
  if (groups.some(([name]) => ['pack', 'e2e'].includes(name))) run('npm', 'run', 'build');
  const files = globSync(groups.flatMap(([, suite]) => tests(suite))).filter((file) => file.endsWith('.test.ts'));
  if (!files.length) throw new Error('Targeted suites matched no tests');
  vitest(...new Set(files));
}

main();
