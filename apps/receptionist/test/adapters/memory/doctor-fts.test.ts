// M5.15: When SQLite lacks FTS5 (simulated via the `hasFts5` seam), `memory.builtin`'s doctor
// check fails naming FTS5 and `create` refuses to start the receptionist rather than run without search.
import { describe, expect, it } from 'vitest';
import { createMemoryBuiltinDescriptor } from '../../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../../src/store/receptionist-store.js';
import { openStore } from '../../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../../src/store/storage.js';

describe('M5.15 missing FTS5 handling', () => {
  it('missing FTS5 is reported', async () => {
    const noFtsBuiltin = createMemoryBuiltinDescriptor({ hasFts5: () => false });

    const findings = await noFtsBuiltin.doctor({
      scope: {
        id: 'studio',
        displayName: 'Studio',
        dir: 'receptionists/studio/adapters/memory.builtin',
        secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
      },
      settings: {},
      env: () => undefined,
    });

    expect(findings.some((f) => f.level === 'fail' && /FTS5/i.test(f.message))).toBe(true);

    const store = await openStore(':memory:');
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const storage = createSqliteScopeStorage(store, noFtsBuiltin.id);
      await expect(
        noFtsBuiltin.create(
          {
            id: 'studio',
            displayName: 'Studio',
            dir: 'receptionists/studio/adapters/memory.builtin',
            secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
            storage,
          },
          {},
        ),
      ).rejects.toThrow(/FTS5/i);
    } finally {
      await store.close();
    }
  });
});
