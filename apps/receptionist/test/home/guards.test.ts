import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertHomeSafe, mkdirPrivate, openPrivate, setPrivateUmask } from '../../src/home/guards.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorToken, secretsPath } from '../../src/home/token.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const scratch = () => mkdtempSync(join(tmpdir(), 'guards-'));
const modeOf = (path: string) => statSync(path).mode & 0o777;

describe('assertHomeSafe', () => {
  it('refuses a home inside a git work tree and through a symlink', () => {
    // This checkout, existing or not yet created.
    expect(() => assertHomeSafe(repoRoot)).toThrow(/git work tree/);
    expect(() => assertHomeSafe(join(repoRoot, 'not', 'there', 'yet'))).toThrow(/git work tree/);

    // Any other work tree: `.git` as a directory, or as a file in a linked worktree.
    const repo = scratch();
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, 'data'));
    expect(() => assertHomeSafe(join(repo, 'data'))).toThrow(/git work tree/);
    const worktree = scratch();
    writeFileSync(join(worktree, '.git'), 'gitdir: /elsewhere\n');
    expect(() => assertHomeSafe(join(worktree, 'home'))).toThrow(/git work tree/);

    // A symlink that lives outside but points into a work tree is judged by its real path.
    const outside = scratch();
    const link = join(outside, 'home');
    symlinkSync(join(repo, 'data'), link);
    expect(() => assertHomeSafe(link)).toThrow(/git work tree/);
    expect(() => assertHomeSafe(join(link, 'nested'))).toThrow(/git work tree/);

    // The error names the path and the fix.
    expect(() => assertHomeSafe(link)).toThrow(new RegExp(`${link}.*--home or CARDEA_HOME`, 's'));
  });

  it('accepts a home outside any work tree, existing or not', () => {
    const home = scratch();
    expect(() => assertHomeSafe(home)).not.toThrow();
    expect(() => assertHomeSafe(join(home, 'a', 'b'))).not.toThrow();
  });
});

describe('private modes', () => {
  let saved: number;
  beforeEach(() => {
    saved = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(saved);
  });

  it('files are 0600 and directories 0700 under umask 022', () => {
    const base = scratch();

    // The helpers give the mode at creation, so even without the private umask the entries are private.
    mkdirPrivate(join(base, 'early', 'nested'));
    expect(modeOf(join(base, 'early'))).toBe(0o700);
    expect(modeOf(join(base, 'early', 'nested'))).toBe(0o700);
    const early = openPrivate(join(base, 'early', 'file'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      // Checked on the open descriptor: the mode was given at open, not fixed afterwards.
      expect(fstatSync(early).mode & 0o777).toBe(0o600);
    } finally {
      closeSync(early);
    }

    setPrivateUmask();
    expect(process.umask(0o077)).toBe(0o077);

    const home = join(base, 'home') as HomePath;
    mkdirPrivate(home);
    expect(modeOf(home)).toBe(0o700);
    createOperatorToken(home);
    expect(modeOf(secretsPath(home))).toBe(0o600);
  });
});
