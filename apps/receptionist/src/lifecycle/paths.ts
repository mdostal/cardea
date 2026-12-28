// Path safety helpers for backup, restore and remove (M5-11).
// Enforces: no backups inside a git work tree, API/MCP targets strictly under <home>/backups/,
// no symlinks followed when copying adapter/recording directories, and private 0700/0600 modes.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { isStrictlyInside } from '../store/slug.js';

export const BACKUPS_DIR = 'backups';

/** True when `targetPath` lies inside a git work tree (any ancestor has a `.git` entry). */
export function isInsideGitWorkTree(targetPath: string): boolean {
  let current = resolve(targetPath);
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * Ensures `target` lies strictly inside `<home>/backups/` (used for API and MCP calls).
 * Creates `<home>/backups/` (mode 0700) when `createRoot` is true and it does not exist yet.
 */
export function assertUnderHomeBackups(
  home: HomePath,
  target: string,
  opts: { createRoot?: boolean } = {},
): { ok: true; resolved: string } | { ok: false; reason: string } {
  const backupsRoot = join(home, BACKUPS_DIR);
  if (opts.createRoot && !existsSync(backupsRoot)) {
    mkdirSync(backupsRoot, { recursive: false, mode: 0o700 });
  }
  if (!existsSync(backupsRoot)) {
    return {
      ok: false,
      reason: `${backupsRoot} does not exist; over the API or MCP, backup paths must be under <home>/backups/`,
    };
  }
  const rootStat = lstatSync(backupsRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { ok: false, reason: `${backupsRoot} is not a real directory; replace it with a real directory` };
  }
  const realRoot = realpathSync(backupsRoot);
  const resolved = resolve(target);
  // Check the existing ancestor if `resolved` does not exist yet.
  let realTarget: string;
  if (existsSync(resolved)) {
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: `${target} is a symlink; Cardea refuses symlinks for backup paths` };
    }
    realTarget = realpathSync(resolved);
  } else {
    const parent = dirname(resolved);
    if (existsSync(parent)) {
      realTarget = join(realpathSync(parent), resolved.slice(parent.length + 1));
    } else {
      realTarget = resolved;
    }
  }
  if (!isStrictlyInside(realRoot, realTarget) && realTarget !== realRoot) {
    return {
      ok: false,
      reason: `Over the API or MCP, backup paths must be under ${backupsRoot}; got ${target}`,
    };
  }
  return { ok: true, resolved: realTarget };
}

/**
 * Recursively copies regular files and directories from `src` to `dst`, skipping symlinks and
 * any entry whose name is in `skipNames` (always skips `secrets.env`).
 */
export function copyTreeNoSymlinks(src: string, dst: string, opts: { skipNames?: ReadonlySet<string> } = {}): void {
  const skip = opts.skipNames ?? new Set<string>();
  mkdirSync(dst, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(src).sort()) {
    // A signed-in Meet profile contains session cookies. Re-authenticate after a restore.
    if (name === 'chrome' && basename(src) === 'channel.meet-browser' && basename(dirname(src)) === 'adapters')
      continue;
    if (name === 'secrets.env' || skip.has(name)) continue;
    const srcPath = join(src, name);
    const dstPath = join(dst, name);
    const stat = lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      copyTreeNoSymlinks(srcPath, dstPath, opts);
    } else if (stat.isFile()) {
      copyFileSync(srcPath, dstPath);
    }
  }
}
