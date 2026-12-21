import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeInstall } from './fake-providers.js';
import { TEST_HOME_UNSET, testHomeRoot } from './test-home.js';

// Where the helper would land if it fell back to the current directory.
const cwdEntries = () => readdirSync(process.cwd()).sort();

describe('the test home guard (PANT-3004)', () => {
  const saved = process.env.CARDEA_HOME;
  let before: string[];
  beforeEach(() => {
    before = cwdEntries();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CARDEA_HOME;
    else process.env.CARDEA_HOME = saved;
  });

  it('returns CARDEA_HOME when it is set', () => {
    expect(testHomeRoot({ CARDEA_HOME: '/some/scratch' })).toBe('/some/scratch');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('refuses a CARDEA_HOME that is %s, and names the fix', (_name, value) => {
    const env: NodeJS.ProcessEnv = value === undefined ? {} : { CARDEA_HOME: value };
    expect(() => testHomeRoot(env)).toThrow(TEST_HOME_UNSET);
    expect(TEST_HOME_UNSET).toContain('run vitest from the repo root with the project config');
    expect(TEST_HOME_UNSET).toContain('set CARDEA_HOME to a scratch dir outside the repo');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('fakeInstall refuses a root that is %s and creates nothing', (_name, value) => {
    if (value === undefined) delete process.env.CARDEA_HOME;
    else process.env.CARDEA_HOME = value;
    expect(() => fakeInstall()).toThrow(/CARDEA_HOME is not set/);
    expect(cwdEntries()).toEqual(before);
    expect(existsSync(join(process.cwd(), 'operator-files'))).toBe(false);
    expect(existsSync(join(process.cwd(), 'instance'))).toBe(false);
  });

  it('fakeInstall still writes under a set CARDEA_HOME, outside the working directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'test-home-guard-'));
    try {
      process.env.CARDEA_HOME = root;
      const install = fakeInstall();
      expect(install.scratch).toBe(join(root, 'operator-files'));
      expect(existsSync(install.scratch)).toBe(true);
      expect(cwdEntries()).toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
