import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { migrate } from '../../src/store/migrate.js';
import { parseSlug } from '../../src/store/slug.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../../src/store/system-store.js';

const dirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('registry migration 0006_removing_state (M5.98)', () => {
  it('removing state is added without losing rows', async () => {
    const home = scratch('cardea-m598-home-') as HomePath;
    const preMigrations = scratch('cardea-m598-mig-');

    // Copy only migrations 0001..0005 (before 0006_removing_state.sql).
    for (const file of readdirSync(REGISTRY_MIGRATIONS).sort()) {
      if (file.endsWith('.sql') && !file.startsWith('0006_')) {
        copyFileSync(join(REGISTRY_MIGRATIONS, file), join(preMigrations, file));
      }
    }

    // Build a registry database at migration 0005 with two receptionists (one ready, one blocked)
    // plus a route_binding referencing one of them.
    const dbPath = join(home, INSTANCE_DB);
    const raw = await openStore(dbPath, { applicationId: REGISTRY_APPLICATION_ID });
    await migrate(raw, preMigrations);
    const rec1 = randomUUID();
    const rec2 = randomUUID();
    const now = new Date().toISOString();
    await raw.run(
      'insert into receptionists (id, slug, brand, blurb, state, last_error, created_at) values (?, ?, ?, ?, ?, ?, ?)',
      [rec1, 'alpha', 'Alpha Co', 'First', 'ready', null, now],
    );
    await raw.run(
      'insert into receptionists (id, slug, brand, blurb, state, last_error, created_at) values (?, ?, ?, ?, ?, ?, ?)',
      [rec2, 'beta', 'Beta Co', 'Second', 'blocked', 'missing_secret', now],
    );
    await raw.run(
      'insert into route_bindings (route_id, receptionist_id, adapter_id, created_at) values (?, ?, ?, ?)',
      ['route-1', rec1, 'channel.phone-twilio', now],
    );
    // Confirm 'removing' was rejected before migration 0006.
    await expect(
      raw.run("update receptionists set state = 'removing' where id = ?", [rec1]),
    ).rejects.toThrow();
    await raw.close();

    // Now open with all migrations (including 0006_removing_state.sql).
    const sys = await openSystemStore(home);
    try {
      expect(sys.applied).toContain('0006_removing_state.sql');

      const rows = await sys.listReceptionists();
      expect(rows).toHaveLength(2);
      const alpha = rows.find((r) => r.slug === 'alpha');
      const beta = rows.find((r) => r.slug === 'beta');
      expect(alpha?.state).toBe('ready');
      expect(beta?.state).toBe('blocked');
      expect(beta?.lastError).toBe('missing_secret');

      // Route binding survived the table rebuild.
      const binding = await sys.findRouteBinding('route-1');
      expect(binding?.slug).toBe('alpha');

      // 'removing' state is now accepted.
      await sys.setReceptionistState(rec1, 'removing', null);
      const alphaSlug = parseSlug('alpha');
      if (!alphaSlug.ok) throw new Error('bad slug');
      const updated = await sys.getReceptionist(alphaSlug.slug);
      expect(updated?.state).toBe('removing');
    } finally {
      await sys.close();
    }
  });
});
