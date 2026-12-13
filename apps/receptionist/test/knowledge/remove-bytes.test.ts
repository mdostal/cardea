// M5.14: Removing a node with `removeNode` and checkpointing leaves neither its title nor its
// body anywhere in the SQLite database file (main tables or FTS5 shadow tables).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MemoryCapability } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('M5.14 secure removal of node text', () => {
  it('removed text leaves the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-remove-bytes-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'cardea.db');

    const secretTitle = 'ZirconiumSentinelTitle98765';
    const secretBody = 'PlutoniumSentinelBody54321';

    const store = await openStore(dbPath);
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
      const memory = (await memoryBuiltin.create(
        {
          id: 'studio',
          displayName: 'Studio',
          dir: 'receptionists/studio/adapters/memory.builtin',
          secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
          storage,
        },
        {},
      )) as MemoryCapability;

      const graph = memory.graph!('operator');
      await graph.upsertNode({
        id: 'to-remove',
        kind: 'info',
        title: secretTitle,
        body: secretBody,
      });

      expect((await graph.search(secretTitle)).length).toBe(1);
      expect(await graph.removeNode('to-remove')).toBe(true);
      expect(await graph.getNode('to-remove')).toBeUndefined();
      expect(await graph.search(secretTitle)).toEqual([]);

      await store.exec('pragma wal_checkpoint(truncate)');
    } finally {
      await store.close();
    }

    const bytes = readFileSync(dbPath);
    expect(bytes.includes(Buffer.from(secretTitle, 'utf8'))).toBe(false);
    expect(bytes.includes(Buffer.from(secretBody, 'utf8'))).toBe(false);
  });
});
