// S8.32 — Given a folder store, When the schedule runs, Then a backup and the recordings are copied there.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testScope } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { storageFolder } from '../../src/adapters/storage/folder.js';
import type { StorageAdapter } from '../../src/contracts/storage.js';
import { initInstance } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { startStorageCopySchedule } from '../../src/lifecycle/storage-copy.js';
import type { Slug } from '../../src/store/slug.js';

import { openSystemStore } from '../../src/store/system-store.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('S8.32 scheduled copy to storage.folder', () => {
  it('copies a backup (instance.db + receptionist snapshot) and recordings to the folder store', async () => {
    const home = tempDir('cardea-s8-32-home-') as HomePath;
    const folder = tempDir('cardea-s8-32-folder-');

    const init = await initInstance(home, {
      slug: 'front-desk' as Slug,
      brand: 'Example Studio',
      blurb: 'Front desk',
      type: 'incoming-calls',
    });
    expect(init.ok).toBe(true);

    // Seed a local recording file and a secrets.env file (which must never be copied).
    const recordingsDir = join(home, 'receptionists', 'front-desk', 'recordings');
    mkdirSync(recordingsDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(recordingsDir, 'call-001.wav'), new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]), { mode: 0o600 });
    writeFileSync(join(home, SECRETS_FILE), 'CARDEA_SECRET__TEST=do-not-copy\n', { mode: 0o600 });

    const sys = await openSystemStore(home);
    await sys.close();
    const scope = { ...testScope(sys.instanceId, storageFolder.id), dir: tempDir('cardea-s8-32-scope-') };
    const store = (await storageFolder.create(scope, { path: folder })) as StorageAdapter;

    const schedule = startStorageCopySchedule({ home, storage: store, intervalMs: 60_000 });
    try {
      const result = await schedule.runNow();
      expect(result.ok).toBe(true);
      expect(result.receptionists).toEqual(['front-desk']);
      expect(result.backupsCopied).toBeGreaterThanOrEqual(2);
      expect(result.recordingsCopied).toBe(1);

      const entries = await store.list();
      const keys = entries.map((e) => e.key);
      expect(keys.some((k) => k.endsWith('/instance.db'))).toBe(true);
      expect(keys.some((k) => k.endsWith('/front-desk/cardea.db'))).toBe(true);
      expect(keys).toContain(`backups/${result.stamp}/front-desk/install-memory.db`);
      expect(keys.some((k) => k.endsWith('/front-desk/manifest.json'))).toBe(true);
      expect(keys).toContain('recordings/front-desk/call-001.wav');
      expect(keys.some((k) => k.includes(SECRETS_FILE))).toBe(false);

      // Verify recording bytes round-tripped intact.
      const copiedAudio = await store.get('recordings/front-desk/call-001.wav');
      expect(Array.from(copiedAudio ?? [])).toEqual([82, 73, 70, 70, 1, 2, 3, 4]);

      // Live SQLite files stay on this machine.
      expect(existsSync(join(home, 'instance.db'))).toBe(true);
      expect(existsSync(join(home, 'receptionists', 'front-desk', 'cardea.db'))).toBe(true);
    } finally {
      schedule.stop();
      await store.dispose?.();
    }
  });
});

it('keeps the claim private, refuses unowned data and rechecks stale handles', async () => {
  const path = tempDir('cardea-owner-');
  const scope = testScope(randomUUID(), storageFolder.id);
  const store = (await storageFolder.create(scope, { path })) as StorageAdapter;
  await store.put('recordings/one', new Uint8Array([1]));
  await expect(store.get('.cardea-owner')).rejects.toThrow(/Reserved/);
  await expect(store.delete('.cardea-owner')).rejects.toThrow(/Reserved/);
  expect((await store.list()).map((row) => row.key)).toEqual(['recordings/one']);
  const marker = join(path, '.cardea-owner');
  writeFileSync(marker, randomUUID());
  await expect(store.get('recordings/one')).rejects.toThrow(/another install/);
  await expect(store.list()).rejects.toThrow(/another install/);
  await expect(store.put('recordings/one', new Uint8Array())).rejects.toThrow(/another install/);
  await expect(store.delete('recordings/one')).rejects.toThrow(/another install/);
  rmSync(marker);
  await expect(storageFolder.create(scope, { path })).rejects.toThrow(/empty storage folder/);
});
