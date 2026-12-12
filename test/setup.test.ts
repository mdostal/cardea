import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const homes: string[] = [];

describe('test setup', () => {
  it('sets CARDEA_TEST=1 for every test process', () => {
    expect(process.env.CARDEA_TEST).toBe('1');
  });

  it('points TMPDIR at a scratch directory outside the repository', () => {
    const tmp = process.env.TMPDIR;
    expect(tmp).toBeDefined();
    expect(tmpdir()).toBe(tmp);
    expect(relative(repoRoot, tmp as string).startsWith('..')).toBe(true);
  });

  it('gives every test a fresh, existing CARDEA_HOME under TMPDIR', () => {
    const home = process.env.CARDEA_HOME as string;
    expect(home.startsWith(tmpdir())).toBe(true);
    expect(statSync(home).isDirectory()).toBe(true);
    homes.push(home);
  });

  it('removes the previous test home and makes a new one', () => {
    const home = process.env.CARDEA_HOME as string;
    expect(homes).toHaveLength(1);
    expect(home).not.toBe(homes[0]);
    expect(existsSync(homes[0] as string)).toBe(false);
  });
});
