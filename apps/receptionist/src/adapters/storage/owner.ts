import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

export const OWNER = '.cardea-owner';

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
