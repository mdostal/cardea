// M6.04: Given a contact that is erased, when the database file and its write-ahead log are read
// byte by byte, no word of the conversations is left, in the text index either.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContactRef, MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { erasePerson } from '../../src/data-handling/erase.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { createSqliteScopeStorage } from '../../src/store/storage.js';

describe('M6.04 erasing a contact removes conversation words from db and WAL', () => {
  it('leaves no byte of the erased contact conversations in the database file or WAL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-m604-'));
    const dbPath = join(dir, 'cardea.db');
    const store = await openStore(dbPath);
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const salt = await ensureContactSalt(store);
      const storage = createSqliteScopeStorage(store, memoryBuiltin.id);
      const memory = (await memoryBuiltin.create(
        {
          id: 'rec-erase',
          displayName: 'Erase Test',
          dir,
          secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
          storage,
        },
        {},
      )) as MemoryCapability;

      const phone = '+15550100123';
      const contactId = contactIdFor(salt, 'phone', phone);
      const attested: ContactRef = { contactId, assurance: 'carrier_attested' };
      const uniqueWord = 'xylophonequartet9917';

      await memory.putConversation?.(attested, {
        conversationId: 'call-erase-1',
        startedAt: '2026-09-01T14:00:00.000Z',
        channel: 'phone',
        turns: [{ role: 'party', text: `Please remember the secret ${uniqueWord} delivery.` }],
      });

      expect((await memory.recall?.(attested, uniqueWord))?.length).toBe(1);

      await erasePerson(
        {
          db: store,
          receptionistId: 'rec-erase',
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

      expect(await memory.recall?.(attested, uniqueWord)).toEqual([]);

      await store.close();

      // Read the database file and WAL (if present) byte by byte.
      const dbBytes = readFileSync(dbPath);
      expect(dbBytes.includes(Buffer.from(uniqueWord, 'utf8'))).toBe(false);
      const walPath = `${dbPath}-wal`;
      if (existsSync(walPath)) {
        const walBytes = readFileSync(walPath);
        expect(walBytes.includes(Buffer.from(uniqueWord, 'utf8'))).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
