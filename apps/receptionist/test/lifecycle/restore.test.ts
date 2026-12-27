import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { listLibrary, RECEPTIONIST_CHARACTER_FILE, receptionistCharacterId } from '../../src/character/library.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import {
  backupReceptionist,
  MANIFEST_FILE,
  RESTORED_PENDING_DOCTOR,
  restoreReceptionist,
} from '../../src/lifecycle/backup-restore.js';
import { openReceptionistStore } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeScratchTracker, mustSlug, seedReceptionist } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.restore (M5.79)', () => {
  it('restore from backup', async () => {
    const home = scratch('cardea-m579-home-') as HomePath;
    const dest = scratch('cardea-m579-dest-');
    const { slug } = await seedReceptionist(home, 'alpha', {
      brand: 'Alpha Clinic',
      calls: 2,
      messages: 3,
    });

    const backup = await backupReceptionist(home, { slug, to: dest, via: 'cli' });
    expect(backup.ok).toBe(true);
    if (!backup.ok) return;

    // Restore under a new slug.
    const restored = await restoreReceptionist(home, {
      from: backup.backupDir,
      asSlug: mustSlug('alpha-copy'),
      via: 'cli',
      actor: 'operator',
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.slug).toBe('alpha-copy');
    expect(restored.state).toBe('blocked');

    // Verify registry state is blocked until doctor passes, and restored DB has the same calls & messages.
    const sys = await openSystemStore(home);
    try {
      const row = await sys.getReceptionist(mustSlug('alpha-copy'));
      expect(row?.state).toBe('blocked');
      expect(row?.lastError).toBe(RESTORED_PENDING_DOCTOR);
      expect(row?.brand).toBe('Alpha Clinic');

      const store = await openReceptionistStore(home, mustSlug('alpha-copy'), sys);
      try {
        const calls = await store.get<{ n: number }>('select count(*) as n from calls');
        const msgs = await store.get<{ n: number }>('select count(*) as n from messages');
        expect(calls?.n).toBe(2);
        expect(msgs?.n).toBe(3);
      } finally {
        await store.close();
      }
    } finally {
      await sys.close();
    }

    // Backup with a newer schema version is refused.
    const manifestPath = join(backup.backupDir, MANIFEST_FILE);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.schemaVersion = '9999';
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const refused = await restoreReceptionist(home, {
      from: backup.backupDir,
      asSlug: mustSlug('alpha-newer'),
      via: 'cli',
      actor: 'operator',
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toContain('newer schema');
    }
  });
});

it('rejects a mismatched snapshot before publishing, then recovers the sharing policy and vector bytes', async () => {
  const home = scratch('cardea-source-') as HomePath;
  const other = scratch('cardea-other-') as HomePath;
  const target = scratch('cardea-target-') as HomePath;
  const { slug, id } = await seedReceptionist(home, 'desk');
  await seedReceptionist(other, 'desk');
  const sys = await openSystemStore(home);
  await sys.setInstallSetting('callers.shared_memory', 'false', {});
  const store = await openReceptionistStore(home, slug, sys);
  await store.installMemory?.run(
    "insert into conversation_vectors values ('one',0,'caller',?,'2026-12-15','fake','sample',x'1234')",
    [id],
  );
  await store.close();
  await sys.close();
  const backup = await backupReceptionist(home, { slug, to: scratch('backup-'), via: 'cli' });
  const foreign = await backupReceptionist(other, { slug, to: scratch('backup-'), via: 'cli' });
  if (!backup.ok || !foreign.ok) throw new Error('backup failed');
  const snapshot = join(backup.backupDir, 'install-memory.db');
  const bytes = readFileSync(snapshot);
  const restore = () => restoreReceptionist(target, { from: backup.backupDir, via: 'cli', actor: 'operator' });
  writeFileSync(snapshot, readFileSync(join(foreign.backupDir, 'install-memory.db')));
  await expect(restore()).rejects.toThrow(/different installs/);
  writeFileSync(snapshot, bytes);
  expect((await restore()).ok).toBe(true);
  const recovered = await openSystemStore(target);
  const desk = await openReceptionistStore(target, slug, recovered);
  try {
    expect(desk.receptionistId).toBe(id);
    expect(await desk.sharedMemory?.()).toBe(false);
    expect(await desk.installMemory?.get('select hex(vector) as bytes from conversation_vectors')).toEqual({
      bytes: '1234',
    });
  } finally {
    await desk.close();
    await recovered.close();
  }
});

it('carries the worn library character in the backup and adopts it back into the library (PANT-3378)', async () => {
  const home = scratch('cardea-chr-home-') as HomePath;
  const { slug } = await seedReceptionist(home, 'desk');
  const imported = importCharacterFromFolder(home, slug, defaultCharacterDir(), {
    adapter: 'default',
    source: 'default',
  });
  if (!imported.ok) throw new Error('import failed');
  const backup = await backupReceptionist(home, { slug, to: scratch('backup-'), via: 'cli' });
  if (!backup.ok) throw new Error('backup failed');
  expect(existsSync(join(backup.backupDir, 'character', 'character.yaml'))).toBe(true);
  expect(existsSync(join(backup.backupDir, RECEPTIONIST_CHARACTER_FILE))).toBe(false);

  const restored = await restoreReceptionist(home, {
    from: backup.backupDir,
    asSlug: mustSlug('desk-copy'),
    via: 'cli',
    actor: 'operator',
  });
  expect(restored.ok).toBe(true);
  // The identical character is kept once, and the copy's own assistant wears it.
  expect(listLibrary(home)).toEqual(['default']);
  expect(receptionistCharacterId(home, 'desk-copy')).toBe('default');
  expect(readInstalledCharacter(home, 'desk-copy')?.manifest.name).toBe('Doorway');
});
