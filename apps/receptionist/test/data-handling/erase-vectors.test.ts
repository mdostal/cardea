// M6.52: Given a contact that is erased, when the database file is read byte by byte,
// no vector row of it is left (neither the vector bytes nor the passage text).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { encodeVector, writeConversationVectors } from '../../src/calls/vectors.js';
import { erasePerson } from '../../src/data-handling/erase.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';

describe('M6.52 erasing a contact removes vector rows from cardea.db byte by byte', () => {
  it('leaves no byte of the erased contact vectors or passages in the database file or WAL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-m652-'));
    const dbPath = join(dir, 'cardea.db');
    const store = await openStore(dbPath);
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const salt = await ensureContactSalt(store);
      const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
      const memory = (await memoryBuiltin.create(
        {
          id: 'rec-erase-vec',
          displayName: 'Erase Vectors Test',
          dir,
          secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
          storage,
        },
        {},
      )) as MemoryCapability;

      const phone = '+15550100999';
      const contactId = contactIdFor(salt, 'phone', phone);
      const uniquePassage = 'Caller: Please check the lithographproof8821 status.';
      // Distinctive 8-float signature unlikely to appear anywhere else in SQLite pages.
      const signature = new Float32Array([
        0.1357911, -0.2468135, 0.9876543, -0.1122334, 0.5566778, -0.8877665, 0.3141592, -0.2718281,
      ]);
      const signatureBytes = Buffer.from(encodeVector(signature));

      await store.run(
        `insert into calls (id, started_at, ended_at, contact_id, caller_assurance, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state)
         values ('call-vec-1', '2026-09-01T14:00:00.000Z', '2026-09-01T14:05:00.000Z', ?, 'carrier_attested', 'channel.phone-twilio', 'runtime.test', 'llm.test', 'hash', 'ended', '{}', '{}', 'off')`,
        [contactId],
      );

      await writeConversationVectors(store, {
        callId: 'call-vec-1',
        contactId,
        day: '2026-09-01',
        model: 'embeddings.openai:text-embedding-3-small',
        passages: [uniquePassage],
        vectors: [signature],
      });

      const beforeRow = await store.get<{ n: number }>(
        'select count(*) as n from conversation_vectors where contact_id = ?',
        [contactId],
      );
      expect(beforeRow?.n).toBe(1);

      await erasePerson(
        {
          db: store,
          receptionistId: '00000000-0000-4000-8000-000000000001',
          dir,
          adapterId: memoryBuiltin.id,
          memory,
          ownGraph: true,
          salt,
          erasers: () => undefined,
          now: () => new Date('2026-09-02T10:00:00.000Z'),
        },
        { phone },
        { actor: 'operator', via: 'cli' },
      );

      const afterRow = await store.get<{ n: number }>(
        'select count(*) as n from conversation_vectors where contact_id = ?',
        [contactId],
      );
      expect(afterRow?.n).toBe(0);

      await store.close();

      const dbBytes = readFileSync(dbPath);
      expect(dbBytes.includes(signatureBytes)).toBe(false);
      expect(dbBytes.includes(Buffer.from('lithographproof8821', 'utf8'))).toBe(false);
      const walPath = `${dbPath}-wal`;
      if (existsSync(walPath)) {
        const walBytes = readFileSync(walPath);
        expect(walBytes.includes(signatureBytes)).toBe(false);
        expect(walBytes.includes(Buffer.from('lithographproof8821', 'utf8'))).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
