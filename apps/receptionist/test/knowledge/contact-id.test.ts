// M5.93: A person added with a phone number is found by the derived salted contact id from any
// spelling of that number, and the same number under another receptionist's salt gives a different
// id that finds nothing.
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';

describe('M5.93 salted contact id resolution', () => {
  it('a number resolves to the salted contact id', async () => {
    const saltA = 'salt-receptionist-alpha-0001';
    const saltB = 'salt-receptionist-beta-0002';

    const store = await openStore(':memory:');
    try {
      await migrate(store, RECEPTIONIST_MIGRATIONS);
      const storage = createSqliteGraphStorage(store, { contactSalt: saltA });
      const now = '2026-02-01T00:00:00.000Z';

      await storage.putNode({
        id: 'person-1',
        kind: 'person',
        title: 'Example Caller',
        props: {},
        visibility: 'private',
        provenance: 'operator',
        created_at: now,
        updated_at: now,
      });
      await storage.replaceKeys('person-1', [
        { nodeId: 'person-1', kind: 'phone', value: '+1 (303) 555-0199', normalised: '+13035550199' },
      ]);

      // Different spelling of the same number under the same receptionist's salt resolves to the same contact id.
      const cidSame = contactIdFor(saltA, 'phone', '1-303-555-0199');
      expect(cidSame).toMatch(/^ct_[0-9a-f]{24}$/);
      const found = await storage.findNodesByContactId(cidSame);
      expect(found.map((n) => n.id)).toEqual(['person-1']);

      // Same number under another receptionist's salt gives a different id and finds nothing.
      const cidOther = contactIdFor(saltB, 'phone', '+13035550199');
      expect(cidOther).not.toBe(cidSame);
      expect(await storage.findNodesByContactId(cidOther)).toEqual([]);
    } finally {
      await store.close();
    }
  });
});
