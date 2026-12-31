import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { plan } from '../../scripts/test-impact.mjs';

const { suites } = parse(readFileSync('.vulcan/settings.yaml', 'utf8')).test_policy;

it('delegates every test to verify exactly once on the full lane', () => {
  const commands = Object.keys(suites).map((key) => suites[key].command);
  expect(commands.filter((cmd) => !cmd.startsWith('node scripts/test-impact.mjs '))).toEqual(['scripts/verify']);
  expect(suites.verify.release_only).toBe(true);
  for (const key of Object.keys(suites)) {
    if (key !== 'verify') expect(plan(key, ['package.json'], 'full')).toBeNull();
  }
});

it('keeps heavy files out of regular projects even for forced runs and targets each directly', () => {
  const paths = ['apps/receptionist/src/meetings/companion/speak-up.ts'];
  expect(plan('application', paths)?.args).toContain('apps/receptionist/test/companion/');
  expect(plan('targeted', paths)).toBeNull();
  for (const name of Object.keys(suites)) {
    if (!suites[name].release_only || name === 'verify') continue;
    const files = plan(name, [])?.args ?? [];
    expect(files.length).toBeGreaterThan(0);
    const sample = files[0] ?? '';
    expect(plan('targeted', [sample])?.groups).toContain(name);
    for (const file of files) {
      const project = file.startsWith('test/') ? 'root' : 'application';
      const args = plan(project, ['package-lock.json'])?.args ?? [];
      expect(args).not.toContain('--changed');
      expect(
        args.some((glob) => matchesGlob(file, glob)),
        file,
      ).toBe(true);
      expect(
        suites.targeted.paths.some((glob: string) => matchesGlob(file, glob)),
        file,
      ).toBe(true);
    }
  }
});

it('targets implementation changes and combines overlapping suites without duplicate files', () => {
  const result = plan('targeted', [
    'apps/receptionist/src/adapters/channel/meet-browser/camera.ts',
    'apps/receptionist/src/wizard/setup.ts',
    'apps/receptionist/src/testing/pack.ts',
    'apps/receptionist/src/update/services.ts',
    'scripts/release-dry-run',
    'scripts/build.mjs',
    'README.md',
  ]);
  expect(result?.groups).toEqual(['meet-browser', 'live', 'wizard-e2e', 'e2e', 'update', 'pack', 'prebuilt', 'readme']);
  expect(result?.build).toBe(true);
  expect(result?.args).toContain('apps/receptionist/test/e2e/test-pack-start.test.ts');
  expect(new Set(result?.args).size).toBe(result?.args.length);
});

it('keeps operator UI live tests separate from real receptionist browsers', () => {
  expect(plan('operator-ui', ['package-lock.json'])?.args).toEqual(['--project', 'operator-ui']);
  expect(plan('operator-ui', ['apps/operator-ui/test/live/contract.test.ts'])?.args).toContain('--changed');
});
