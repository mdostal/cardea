// Filesystem-backed `StorageAdapter` shared by `storage.local` and `storage.folder`.
// Refuses symlinks and path traversal, and writes files with private permissions (0700/0600).
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { assertValidStorageKey, type StorageAdapter, type StorageEntry } from '../../contracts/storage.js';

const OWNER = '.cardea-owner';

export function checkOwner(root: string, instanceId: string): void {
  const marker = join(root, OWNER);
  if (!lstatSync(root).isDirectory() || !lstatSync(marker).isFile() || readFileSync(marker, 'utf8') !== instanceId) {
    throw new Error('Storage folder belongs to another install or has an invalid owner marker.');
  }
}

/** Only an empty directory may be claimed. Exclusive creation arbitrates simultaneous first use. */
export function claimFolder(path: string, instanceId: string): () => void {
  const root = resolve(path);
  if (!z.uuid().safeParse(instanceId).success) throw new Error('Storage folder requires the install instance id.');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error('Storage folder must be a real directory.');
  const marker = join(root, OWNER);
  if (!lstatSync(marker, { throwIfNoEntry: false })) {
    if (readdirSync(root).length) throw new Error('Use an empty storage folder or one owned by this install.');
    writeFileSync(marker, instanceId, { flag: 'wx', mode: 0o600 });
  }
  const verify = () => checkOwner(root, instanceId);
  verify();
  return verify;
}

function assertContained(rootDir: string, key: string): string {
  assertValidStorageKey(key);
  if (key.split('/')[0]?.toLowerCase() === OWNER) throw new Error('Reserved storage key.');
  const full = resolve(rootDir, key);
  const rel = relative(rootDir, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Storage key escapes root directory: "${key}".`);
  }
  return full;
}

function assertNoSymlinkPrefix(rootDir: string, targetPath: string): void {
  const rel = relative(rootDir, targetPath);
  if (!rel || rel.startsWith('..')) return;
  const parts = rel.split(sep);
  let cur = rootDir;
  for (const part of parts) {
    cur = join(cur, part);
    const stat = lstatSync(cur, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in storage path: ${cur}`);
    }
  }
}

function walkFiles(rootDir: string, currentDir: string, out: StorageEntry[]): void {
  if (!existsSync(currentDir)) return;
  for (const name of readdirSync(currentDir).sort()) {
    if (name === OWNER) continue;
    const full = join(currentDir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      walkFiles(rootDir, full, out);
    } else if (stat.isFile()) {
      const key = relative(rootDir, full).split(sep).join('/');
      out.push({
        key,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }
}

/** Creates a filesystem-backed `StorageAdapter` rooted at `rootDir`. */
export function createFsStorageAdapter(rootDir: string, verify?: () => void): StorageAdapter {
  const root = resolve(rootDir);
  if (!isAbsolute(root)) {
    throw new Error(`Storage root must be an absolute path: ${rootDir}`);
  }
  if (existsSync(root) && lstatSync(root).isSymbolicLink()) {
    throw new Error(`Refusing symlink as storage root: ${root}`);
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });

  return {
    async put(key: string, data: Uint8Array): Promise<void> {
      verify?.();
      const dest = assertContained(root, key);
      assertNoSymlinkPrefix(root, dest);
      const parent = dirname(dest);
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      writeFileSync(dest, data, { mode: 0o600 });
      chmodSync(dest, 0o600);
    },

    async get(key: string): Promise<Uint8Array | undefined> {
      verify?.();
      const dest = assertContained(root, key);
      assertNoSymlinkPrefix(root, dest);
      if (!existsSync(dest)) return undefined;
      const stat = lstatSync(dest);
      if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
      return new Uint8Array(readFileSync(dest));
    },

    async list(prefix?: string): Promise<StorageEntry[]> {
      verify?.();
      const entries: StorageEntry[] = [];
      walkFiles(root, root, entries);
      const filtered =
        prefix !== undefined && prefix !== '' ? entries.filter((entry) => entry.key.startsWith(prefix)) : entries;
      return filtered.sort((a, b) => a.key.localeCompare(b.key));
    },

    async delete(key: string): Promise<void> {
      verify?.();
      const dest = assertContained(root, key);
      assertNoSymlinkPrefix(root, dest);
      if (!existsSync(dest)) return;
      rmSync(dest, { force: true });
    },

    async dispose(): Promise<void> {
      // No open handles to drain.
    },
  };
}
