// M5.37: A file over the 10 MB size limit, one over the 20,000 row limit, and one with a 20 KB row
// are each refused naming the limit and nothing is written.
import { describe, expect, it } from 'vitest';
import {
  CONTACT_IMPORT_MAX_BYTES,
  CONTACT_IMPORT_MAX_ROWS,
  parseContactImport,
} from '../../../src/knowledge/contact-import/parse.js';
import { KnowledgeRefusal } from '../../../src/knowledge/service.js';
import { knowledgeHome } from '../ops-support.js';

describe('M5.37 contact import limits', () => {
  it('limits are checked before any write', async () => {
    const h = await knowledgeHome();

    // 1. File over 10 MB size limit.
    const overSize = `Name,Email\n${'a'.repeat(CONTACT_IMPORT_MAX_BYTES + 10)}`;
    expect(() => parseContactImport('big.csv', overSize)).toThrow(KnowledgeRefusal);
    expect(() => parseContactImport('big.csv', overSize)).toThrow(/10 MB/);

    // 2. File over 20,000 rows.
    const manyRows: string[] = ['Name,Email'];
    for (let i = 1; i <= CONTACT_IMPORT_MAX_ROWS + 1; i++) {
      manyRows.push(`P${i},p${i}@example.com`);
    }
    const overRowsText = manyRows.join('\n');
    await expect(
      h.invoke(
        'contacts.import',
        {
          slug: 'studio',
          file: { name: 'many.csv', text: overRowsText },
        },
        { confirmed: true },
      ),
    ).rejects.toThrow(/20,000 row/);

    // 3. Row over 16 KB (20 KB row) after a valid first row.
    const bigRowCsv = [
      'Name,Email',
      'First Valid,first@example.com',
      `"${'X'.repeat(20 * 1024)}",second@example.com`,
    ].join('\n');
    await expect(
      h.invoke(
        'contacts.import',
        {
          slug: 'studio',
          file: { name: 'wide.csv', text: bigRowCsv },
        },
        { confirmed: true },
      ),
    ).rejects.toThrow(/16 KB/);

    // Nothing was written for any of the refused files.
    const found = (await h.invoke('contacts.find', {
      slug: 'studio',
      email: 'first@example.com',
    })) as { contacts: unknown[] };
    expect(found.contacts).toHaveLength(0);
  });
});
