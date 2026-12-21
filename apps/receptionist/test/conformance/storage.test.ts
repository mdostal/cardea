// S8.31 — Given `storage.folder`, When the conformance suite runs, Then it passes.
// Also runs the same suite against `storage.local` so every built-in storage adapter is verified.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testScope } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { storageFolder } from '../../src/adapters/storage/folder.js';
import { storageLocal } from '../../src/adapters/storage/local.js';
import { storageConformance } from './storage.suite.js';

const temps: string[] = [];

function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

vitest.afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

storageConformance(
  {
    id: storageLocal.id,
    create: async () => {
      const dir = freshDir('cardea-storage-local-');
      const scope = { ...testScope('_install', storageLocal.id), dir };
      return storageLocal.create(scope, {});
    },
  },
  vitest,
);

storageConformance(
  {
    id: storageFolder.id,
    create: async () => {
      const dir = freshDir('cardea-storage-folder-');
      const scope = { ...testScope(randomUUID(), storageFolder.id), dir: freshDir('cardea-storage-scope-') };
      return storageFolder.create(scope, { path: dir });
    },
  },
  vitest,
);
