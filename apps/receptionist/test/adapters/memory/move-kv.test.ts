// M5.11: One-time data move of `memory.builtin` records from `adapter_kv` into the SQLite graph.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContactRef, MemoryCapability } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSqliteGraphStorage,
  KV_MOVE_MARKER_KEY,
  memoryBuiltin,
  moveKvToGraph,
} from '../../../src/adapters/memory/builtin/index.js';
import { migrate } from '../../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../../src/store/receptionist-store.js';
import { openStore } from '../../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../../src/store/storage.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

/** Builds a migrations directory containing only 0001..0007 (the schema before 0008_knowledge_graph.sql). */
function previousMigrationsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-prev-mig-'));
  tempDirs.push(dir);
  for (const file of readdirSync(RECEPTIONIST_MIGRATIONS)) {
    if (file.startsWith('0008_')) continue;
    cpSync(join(RECEPTIONIST_MIGRATIONS, file), join(dir, file));
  }
  return dir;
}

const ATTESTED: ContactRef = { contactId: 'ct_111122223333444455556666', assurance: 'carrier_attested' };

describe('M5.11 key-value data move', () => {
  it.each([true, false])('preserves recall and wipes old bytes, already copied = %s', async (copied) => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-cleanup-'));
    tempDirs.push(dir);
    const store = await openStore(join(dir, 'cardea.db'));
    const planted = 'obsolete-envelope-only-782341';
    const containsText = () => readdirSync(dir).some((file) => readFileSync(join(dir, file)).includes(planted));
    try {
      // 1. Migrate to previous schema (0001..0007) and seed adapter_kv directly as previous builtin did.
      await migrate(store, previousMigrationsDir());

      const callRecord = {
        callId: 'call-99',
        endedAt: '2026-02-01T12:00:00.000Z',
        outcome: 'ended',
        summary: 'Caller asked about studio hours.',
      };
      const pub1 = {
        id: 'faq-hours',
        kind: 'faq',
        title: 'Opening hours',
        body: 'Monday to Friday, nine to five.',
        updated_at: '2026-02-01',
      };
      const pub2 = {
        id: 'offer-advisory',
        kind: 'offer',
        title: 'Advisory retainer',
        body: 'Monthly advisory sessions.',
        updated_at: '2026-02-01',
      };

      const seedKv = createSqliteScopeStorage(store, memoryBuiltin.id);
      await seedKv.set(
        `e:${JSON.stringify([ATTESTED.contactId, 'call/call-99'])}`,
        JSON.stringify({ obsolete: planted, v: 1, value: callRecord, visibility: 'private', provenance: 'summary' }),
      );
      await seedKv.set(
        `e:${JSON.stringify([ATTESTED.contactId, 'last_call'])}`,
        JSON.stringify({ obsolete: planted, v: 1, value: callRecord, visibility: 'private', provenance: 'summary' }),
      );
      await seedKv.set(
        `e:${JSON.stringify([null, 'faq-hours'])}`,
        JSON.stringify({ v: 1, value: pub1, visibility: 'public', provenance: 'operator' }),
      );
      await seedKv.set(
        `e:${JSON.stringify([null, 'offer-advisory'])}`,
        JSON.stringify({ v: 1, value: pub2, visibility: 'public', provenance: 'operator' }),
      );
      // A public record nobody vouched for moves as a node and is never projected.
      await seedKv.set(
        `e:${JSON.stringify([null, 'info-heard'])}`,
        JSON.stringify({
          v: 1,
          value: { ...pub1, id: 'info-heard', kind: 'info' },
          visibility: 'public',
          provenance: 'transcript',
        }),
      );
      await seedKv.set('public-index', JSON.stringify(['faq-hours', 'offer-advisory', 'info-heard']));

      // 2. Apply migration 0008 and open memory.builtin the first time.
      await migrate(store, RECEPTIONIST_MIGRATIONS);

      const openMemory = async (): Promise<MemoryCapability> => {
        const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
        return (await memoryBuiltin.create(
          {
            id: 'studio',
            displayName: 'Studio',
            dir: 'receptionists/studio/adapters/memory.builtin',
            secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
            storage,
          },
          {},
        )) as MemoryCapability;
      };

      const queue = createSqliteScopeStorage(store, 'memory.mcp');
      await queue.set('queue', 'keep');
      const card = `e:${JSON.stringify([ATTESTED.contactId, 'card'])}`;
      await seedKv.set(card, 'keep');
      if (copied) await moveKvToGraph(store, createSqliteGraphStorage(store));
      await store.exec(`create trigger require_marker before delete on adapter_kv
        when not exists(select 1 from adapter_kv where key='${KV_MOVE_MARKER_KEY}')
        begin select raise(abort,'missing marker'); end`);
      await store.get('pragma wal_checkpoint(truncate)');
      expect(containsText()).toBe(true);
      const first = await openMemory();
      expect(containsText()).toBe(false);
      expect(await queue.get('queue')).toBe('keep');
      expect(await seedKv.get(card)).toBe('keep');
      expect(await seedKv.get('public-index')).toBeUndefined();
      expect(await first.get('call/call-99', { contact: ATTESTED })).toEqual(callRecord);
      expect(await first.get('faq-hours')).toEqual(pub1);
      const graph = first.graph!('operator');

      // Calls are interaction nodes for the right contact.
      const interactions = await graph.listNodes({ kind: 'interaction' });
      expect(interactions.length).toBe(2);
      expect(interactions.every((n) => n.contactId === ATTESTED.contactId)).toBe(true);
      expect(interactions.some((n) => n.props.key === 'call/call-99')).toBe(true);
      expect(interactions.some((n) => n.props.key === 'last_call')).toBe(true);

      // get('last_call', { contact }) returns the same value as before.
      expect(await first.get('last_call', { contact: ATTESTED })).toEqual(callRecord);

      // Public entries are listed and searchable.
      const listed = await first.public().list();
      expect(listed.map((e) => e.id).sort()).toEqual(['faq-hours', 'offer-advisory']);
      const searched = await first.public().search!('retainer');
      expect(searched.map((e) => e.id)).toEqual(['offer-advisory']);
      expect((await graph.getNode('info-heard'))?.provenance).toBe('transcript');

      // Marker row was written and old adapter_kv rows have gone.
      const marker = await store.get<{ value: string }>('select value from adapter_kv where key = ?', [
        KV_MOVE_MARKER_KEY,
      ]);
      expect(marker).toBeDefined();
      const oldKvCount = await store.get<{ c: number }>(
        "select count(*) as c from adapter_kv where key like 'memory.builtin/e:%' and value != 'keep'",
      );
      expect(oldKvCount?.c).toBe(0);

      // 3. Second open changes nothing.
      const snapshotBefore = await store.all('select id, kind, title, updated_at from kg_nodes order by id');
      await first.put('call/new', 'new note', { contact: ATTESTED, visibility: 'private', provenance: 'summary' });
      const second = await openMemory();
      const snapshotAfter = await store.all('select id, kind, title, updated_at from kg_nodes order by id');
      expect(await second.get('call/new', { contact: ATTESTED })).toBe('new note');
      expect(snapshotAfter).toEqual(snapshotBefore);
      expect(await second.get('last_call', { contact: ATTESTED })).toEqual(callRecord);
    } finally {
      await store.close();
    }
  });
});
