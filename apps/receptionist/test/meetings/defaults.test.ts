// D4.22 — Given a new receptionist and one from before, When an invitation from an unknown organiser
// arrives, Then the new one joins and the old one holds it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decide } from '../../src/meetings/policy.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { meetingsOf } from '../../src/settings/schema.js';
import { readSettings, seedSettings } from '../../src/settings/service.js';
import { migrate } from '../../src/store/migrate.js';
import { openStore } from '../../src/store/sqlite.js';

const RECEPTIONIST_MIGRATIONS = join(import.meta.dirname, '../../src/store/migrations/receptionist');

const dirs: string[] = [];
const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-d4-defaults-'));
  dirs.push(dir);
  return join(dir, 'receptionist.db');
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const invitation = (organiser: string) => ({
  cancelled: false,
  organiser,
  startsAt: 100_000,
  endsAt: 200_000,
  wayIn: 'usable' as const,
});

const day = { joins: 0, taken: [] as { startsAt: number; endsAt: number }[] };

describe('D4.22: meetings.auto_join default and migration', () => {
  it('new receptionist joins an unknown organiser by default', async () => {
    const store = await openStore(tempDb());
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      await seedSettings(store, { receptionistId: '00000000-0000-4000-8000-000000000001' });
      const { document } = await readSettings(store);
      expect(meetingsOf(document).auto_join).toBe('anyone');
      const decision = decide(invitation('stranger@example.com'), meetingsOf(document), day, 50_000);
      expect(decision).toEqual({ act: 'join', reason: 'unknown_organiser' });
    } finally {
      await store.close();
    }
  });

  it('existing receptionist without auto_join keeps trusted_organisers after migration and holds unknown organisers', async () => {
    const store = await openStore(tempDb());
    try {
      // Run all migrations up to 0014, then seed a pre-D50 settings document without meetings.auto_join.
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      await store.run("delete from schema_migrations where version = '0015'");
      const oldDoc = defaultSettings();
      await store.run('insert into settings (singleton, document, updated_at) values (1, ?, ?)', [
        JSON.stringify(oldDoc),
        new Date().toISOString(),
      ]);

      // Apply migration 0015.
      const { applied } = await migrate(store, RECEPTIONIST_MIGRATIONS);
      expect(applied).toEqual(['0015_meetings_auto_join_default.sql']);

      const { document } = await readSettings(store);
      expect(meetingsOf(document).auto_join).toBe('trusted_organisers');
      const decision = decide(invitation('stranger@example.com'), meetingsOf(document), day, 50_000);
      expect(decision).toEqual({ act: 'hold', reason: 'unknown_organiser' });
    } finally {
      await store.close();
    }
  });

  it('existing receptionist with explicit auto_join keeps its value after migration', async () => {
    const store = await openStore(tempDb());
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      await store.run("delete from schema_migrations where version = '0015'");
      const oldDoc = { ...defaultSettings(), meetings: { auto_join: 'off' as const } };
      await store.run('insert into settings (singleton, document, updated_at) values (1, ?, ?)', [
        JSON.stringify(oldDoc),
        new Date().toISOString(),
      ]);

      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const { document } = await readSettings(store);
      expect(meetingsOf(document).auto_join).toBe('off');
    } finally {
      await store.close();
    }
  });
});
