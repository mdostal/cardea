import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
