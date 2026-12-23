// `cardea update migrate` (PANT-3318): opens every database of a home with this version's code, which
// runs its forward-only migrations, and names each one that fails. The service would start with a
// failed receptionist blocked and its health still ok, so an update runs this before it restarts.
import type { HomePath } from '../home/resolve.js';
import { openInstallMemoryStore } from '../store/install-memory-store.js';
import { openReceptionistStore } from '../store/receptionist-store.js';
import { openSystemStore } from '../store/system-store.js';

export interface MigrateReport {
  migrated: string[];
  failed: { database: string; reason: string }[];
}

export async function migrateHome(home: HomePath): Promise<MigrateReport> {
  const report: MigrateReport = { migrated: [], failed: [] };
  let registry: Awaited<ReturnType<typeof openSystemStore>>;
  try {
    registry = await openSystemStore(home);
  } catch (error) {
    report.failed.push({ database: 'instance.db', reason: (error as Error).message });
    return report;
  }
  try {
    report.migrated.push('instance.db');
    try {
      const memory = await openInstallMemoryStore(home, { instanceId: registry.instanceId });
      await memory.close();
      report.migrated.push('install/memory.db');
    } catch (error) {
      report.failed.push({ database: 'install/memory.db', reason: (error as Error).message });
    }
    for (const row of await registry.listReceptionists()) {
      const database = `receptionists/${row.slug}`;
      try {
        const store = await openReceptionistStore(home, row.slug, registry);
        await store.close();
        report.migrated.push(database);
      } catch (error) {
        report.failed.push({ database, reason: (error as Error).message });
      }
    }
  } finally {
    await registry.close();
  }
  return report;
}
