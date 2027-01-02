// Pantheon's full lane schedules every command. Only scripts/verify should run tests there.
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { parse } from 'yaml';

const { suites, force_all: shared } = parse(readFileSync('.vulcan/settings.yaml', 'utf8')).test_policy;
const base = process.env.CARDEA_TEST_BASE || 'origin/dev';

const heavy = Object.entries(suites).filter(([name, suite]) => suite.release_only && name !== 'verify');
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });

// Imports through the operations registry reach hundreds of unrelated tests.
// Prefer a mirrored area. Mixed or unmapped changes fall back to Vitest's graph.
function areas(changed) {
  const filters = new Set();
  for (const file of changed) {
    if (file.startsWith('packages/conversation/src/')) return [];
    if (!file.startsWith('apps/receptionist/')) continue;
    const [, , tree, area, sub] = file.split('/');
    if (!['src', 'test'].includes(tree) || !sub || area === 'support' || area === 'fixtures') return [];
    const root = 'apps/receptionist/test/';
    const nested = `${area}/${sub}`;
    const hasTests = (dir) => globSync(`${root}${dir}/**/*.test.ts`).length > 0;
    if (nested === 'meetings/companion') filters.add(`${root}companion/`);
    if (hasTests(nested)) filters.add(`${root}${nested}/`);
    else if (hasTests(area)) filters.add(`${root}${area}/`);
    else return [];
  }
  return [...filters];
}

export function plan(selected, changed, pool) {
  if (pool === 'full') return null;
  if (selected === 'engine') return { args: ['--project', 'engine'] };
  const hits = (paths) => changed.some((file) => paths.some((glob) => matchesGlob(file, glob)));
  // The test paths in each heavy suite are also its Vitest filters. Keep them out of ordinary runs.
  const tests = (suite) => suite.paths.filter((path) => path.includes('/test/') || path.startsWith('test/'));
  const exclude = heavy.flatMap(([, suite]) =>
    tests(suite).flatMap((path) => ['--exclude', `**/${path.replace('apps/receptionist/', '')}`]),
  );
  if (selected === 'root') return { args: ['--project', 'root', ...exclude] };
  if (selected === 'application' || selected === 'operator-ui') {
    const force = hits([
      ...shared,
      '.vulcan/**',
      'package.json',
      'package-lock.json',
      '**/schema.*',
      '**/migrations/**',
    ]);
    const filters = selected === 'application' ? areas(changed) : [];
    const impact = filters.length ? filters : ['--changed', base];
    return {
      args: [
        '--project',
        selected,
        ...(selected === 'application' ? exclude : []),
        ...(force ? [] : [...impact, '--passWithNoTests']),
      ],
    };
  }

  // release_only is unconditional in Pantheon, even on direct edits. Route those PRs here.
  const groups = heavy.filter(([name, suite]) => (selected === 'targeted' ? hits(suite.paths) : selected === name));
  if (!groups.length) {
    if (selected !== 'targeted') throw new Error(`Unknown test suite ${selected}`);
    return null;
  }
  const files = groups.flatMap(([name, suite]) => {
    const matches = globSync(tests(suite)).filter((file) => file.endsWith('.test.ts'));
    if (!matches.length) throw new Error(`${name} matched no tests`);
    return matches;
  });
  return {
    groups: groups.map(([name]) => name),
    build: groups.some(([name]) => ['pack', 'e2e'].includes(name)),
    args: [...new Set(files)],
  };
}

function main(selected) {
  const pool = process.env.PANTHEON_RUN_LOCK_HELD;
  const changed =
    pool === 'full' || selected === 'engine'
      ? []
      : execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], { encoding: 'utf8' })
          .split('\0')
          .filter(Boolean);
  const step = plan(selected, changed, pool);
  if (!step) {
    console.log(pool === 'full' ? `${selected} covered by scripts/verify` : 'No heavy suite paths changed');
    return;
  }
  if (step.groups) console.log('Targeted suites:', step.groups.join(', '));
  if (step.build) run('npm', 'run', 'build');
  if (selected === 'operator-ui') run(process.execPath, 'apps/operator-ui/scripts/tokens.mjs');
  run(process.execPath, 'node_modules/vitest/vitest.mjs', 'run', ...step.args);
}

if (import.meta.main) main(process.argv[2]);
