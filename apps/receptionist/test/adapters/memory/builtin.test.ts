// R0.6: `memory.builtin` is registered, passes the memory conformance suite over the SQLite storage,
// and through the adapter mechanism keeps each receptionist's memory in that receptionist's own
// file. The `adapter_kv` table comes with the receptionist settings migration.
import type { ContactRef, MemoryCapability } from '@cardea/conversation';
import { type MemoryFixture, memoryConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { MEMORY_SAMPLES } from '../../../../../packages/conversation/test/support/memory-samples.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { memoryBuiltin } from '../../../src/adapters/memory/builtin/index.js';
import { rememberCall } from '../../../src/calls/memory-writer.js';
import type { ChooseAdapter } from '../../../src/core/adapters.js';
import { createAdapterMechanism } from '../../../src/core/main.js';
import { migrate } from '../../../src/store/migrate.js';
import { RECEPTIONIST_APPLICATION_ID, RECEPTIONIST_MIGRATIONS } from '../../../src/store/receptionist-store.js';
import type { HomePath } from '../../../src/store/slug.js';
import { openStore, type Store } from '../../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../../src/store/storage.js';
import { receptionistDbPath } from '../../store/fixtures.js';
import { homeWith } from '../../support/adapter-home.js';

/** A conformance fixture over SQLite: one in-memory migrated database per scope, as one file per receptionist. */
function sqliteFixture(): MemoryFixture & { dispose(): Promise<void> } {
  const stores = new Map<string, Promise<Store>>();
  const storeOf = (scopeId: string): Promise<Store> => {
    let store = stores.get(scopeId);
    if (store === undefined) {
      store = openStore(':memory:').then(async (opened) => {
        await migrate(opened, RECEPTIONIST_MIGRATIONS);
        return opened;
      });
      stores.set(scopeId, store);
    }
    return store;
  };
  return {
    async open(scopeId) {
      const storage = createSqliteScopeStorage(await storeOf(scopeId), memoryBuiltin.id);
      const scope = {
        id: scopeId,
        displayName: scopeId,
        dir: `receptionists/${scopeId}/adapters/${memoryBuiltin.id}`,
        secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
        storage,
      };
      return (await memoryBuiltin.create(scope, {})) as MemoryCapability;
    },
    async rewriteStored(scopeId, change) {
      const store = await storeOf(scopeId);
      for (const row of await store.all<{ key: string; value: string }>('select key, value from adapter_kv')) {
        await store.run('update adapter_kv set value = ? where key = ?', [change(row.value), row.key]);
      }
      await store.exec('pragma ignore_check_constraints = on');
      try {
        for (const row of await store.all<{ id: string; visibility: string }>('select id, visibility from kg_nodes')) {
          const { visibility } = JSON.parse(change(JSON.stringify({ visibility: row.visibility }))) as {
            visibility?: unknown;
          };
          // The column holds text, so a tampered value of another type is stored as its JSON.
          const stored = typeof visibility === 'string' ? visibility : (JSON.stringify(visibility) ?? '');
          await store.run('update kg_nodes set visibility = ? where id = ?', [stored, row.id]);
        }
      } finally {
        await store.exec('pragma ignore_check_constraints = off');
      }
    },
    async dispose() {
      for (const store of stores.values()) await (await store).close();
    },
  };
}

memoryConformance({ id: 'memory.builtin over SQLite', create: async () => sqliteFixture() }, vitest, MEMORY_SAMPLES);

/** Removes the adapter storage table from a receptionist's file, as in a file the settings migration has not reached. */
async function dropAdapterStorage(home: HomePath, slug: string): Promise<void> {
  const store = await openStore(receptionistDbPath(home, slug), { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    await store.exec('DROP TABLE adapter_kv');
  } finally {
    await store.close();
  }
}

const chooseBuiltin: ChooseAdapter = (_scopeId, capability) =>
  capability === 'memory' ? { adapterId: 'memory.builtin', settings: {}, revision: 1 } : null;

async function memoryOf(runtime: ReturnType<ReturnType<typeof createAdapterMechanism>['open']>, slug: string) {
  const resolved = await runtime.resolver.get(slug, 'memory');
  if (!resolved.ok) throw new Error(resolved.reason);
  expect(resolved.adapterId).toBe('memory.builtin');
  return resolved.instance as MemoryCapability;
}

const ATTESTED: ContactRef = { contactId: 'contact-example-1', assurance: 'carrier_attested' };
const CLAIMED: ContactRef = { contactId: 'contact-example-1', assurance: 'claimed' };

describe('R0.6 memory.builtin in the application', () => {
  it('builtin over SQLite passes the full suite', async () => {
    const fixture = sqliteFixture();
    try {
      const mem = await fixture.open('suite-check', { sessionId: 'suite-1', channel: 'live' });
      expect(mem.features()).toEqual({
        graph: true,
        search: true,
        erase: true,
        export: true,
        conversations: true,
      });
      expect(typeof mem.graph).toBe('function');
      expect(typeof mem.forget).toBe('function');
      expect(typeof mem.export).toBe('function');
      expect(typeof mem.public().search).toBe('function');
      expect(typeof mem.putConversation).toBe('function');
      expect(typeof mem.recall).toBe('function');
      expect(typeof mem.removeConversation).toBe('function');
    } finally {
      await fixture.dispose();
    }
  });

  it('is registered in the static adapter list', () => {
    expect(ADAPTERS).toContain(memoryBuiltin);
    expect(memoryBuiltin).toMatchObject({ id: 'memory.builtin', capability: 'memory', firstParty: true });
    expect(memoryBuiltin.needsStorage).toBe(true);
    expect(memoryBuiltin.secrets).toEqual([]);
    expect(Object.isFrozen(memoryBuiltin)).toBe(true);
    // Built with the application's own capability list, the registry accepts it.
    expect(createAdapterMechanism({ env: {} }).registry.get('memory.builtin')).toBe(memoryBuiltin);
  });

  it("persists in the receptionist's own file, and one receptionist never reads another's", async () => {
    const home = await homeWith('studio', 'annex');
    const mechanism = createAdapterMechanism({ env: {}, choose: chooseBuiltin });

    const first = mechanism.open(home);
    try {
      const studio = await memoryOf(first, 'studio');
      await studio.put('note', 'Studio only.');
      await studio.put(
        'last_call',
        { summary: 'Asked about a delivery.' },
        { contact: ATTESTED, provenance: 'summary' },
      );
      const annex = await memoryOf(first, 'annex');
      expect(await annex.get('note')).toBeUndefined();
      expect(await annex.get('last_call', { contact: ATTESTED })).toBeUndefined();
      await annex.put('note', 'Annex only.');
    } finally {
      await first.close();
    }

    // A new process: what was stored is still there, each in its own file.
    const second = mechanism.open(home);
    try {
      const studio = await memoryOf(second, 'studio');
      expect(await studio.get('note')).toBe('Studio only.');
      expect(await studio.entry('last_call', { contact: ATTESTED })).toEqual({
        value: { summary: 'Asked about a delivery.' },
        visibility: 'private',
        provenance: 'summary',
      });
      expect(await studio.get('last_call', { contact: CLAIMED })).toBeUndefined();
      expect(await (await memoryOf(second, 'annex')).get('note')).toBe('Annex only.');
    } finally {
      await second.close();
    }

    for (const [slug, note] of [
      ['studio', 'Studio only.'],
      ['annex', 'Annex only.'],
    ] as const) {
      const store = await openStore(receptionistDbPath(home, slug), { applicationId: RECEPTIONIST_APPLICATION_ID });
      try {
        const rows = await store.all<{ key: string; value: string }>('select key, value from adapter_kv');
        expect(rows.every((row) => row.key.startsWith('memory.builtin/'))).toBe(true);
        const text = JSON.stringify(rows);
        expect(text).toContain(note);
        expect(text).not.toContain(slug === 'studio' ? 'Annex only.' : 'Studio only.');
      } finally {
        await store.close();
      }
    }
  });

  it('post-call code remembers a call through it and records a refusal as a refusal', async () => {
    const home = await homeWith('studio');
    const runtime = createAdapterMechanism({ env: {}, choose: chooseBuiltin }).open(home);
    try {
      const memory = await memoryOf(runtime, 'studio');
      const record = {
        callId: 'session-1',
        endedAt: '2026-01-15T10:00:00.000Z',
        outcome: 'ended',
        summary: 'A short call.',
      } as const;
      expect(await rememberCall(memory, ATTESTED, record)).toBe('remembered');
      expect(await memory.get('last_call', { contact: ATTESTED })).toEqual(record);
      // The adapter's refusal is the class the post-call code checks for.
      const refusing = {
        get: memory.get,
        put: (key: string, value: unknown) => memory.put(key, value, { contact: CLAIMED }),
      };
      expect(await rememberCall(refusing, ATTESTED, record)).toBe('not remembered: assurance');
    } finally {
      await runtime.close();
    }
  });

  it('says what is missing when the file has no adapter storage yet', async () => {
    const home = await homeWith('studio');
    await dropAdapterStorage(home, 'studio');
    const runtime = createAdapterMechanism({ env: {}, choose: chooseBuiltin }).open(home);
    try {
      const resolved = await runtime.resolver.get('studio', 'memory');
      expect(resolved.ok).toBe(false);
      expect(resolved).toMatchObject({ reason: expect.stringContaining('memory.builtin needs adapter storage') });
    } finally {
      await runtime.close();
    }
  });
});
