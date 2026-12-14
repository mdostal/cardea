// M5.38: A failure injected at row 30 of 50 rolls back the entire transaction so no row is written.
import { describe, expect, it } from 'vitest';
import { openKnowledge } from '../../../src/core/knowledge.js';
import type { Slug } from '../../../src/store/slug.js';
import { knowledgeHome } from '../ops-support.js';

function makeCsv50(): string {
  const lines = ['Name,Email,Phone'];
  for (let i = 1; i <= 50; i++) {
    const num = String(i).padStart(2, '0');
    lines.push(`Atomic Person ${num},atomic.${num}@example.com,+155555503${num}`);
  }
  return lines.join('\n');
}

describe('M5.38 atomic import', () => {
  it('one transaction', async () => {
    const h = await knowledgeHome();
    const access = await openKnowledge(h.mechanism, h.home, 'studio' as Slug);
    try {
      await expect(
        access.importContacts({
          fileName: 'atomic.csv',
          text: makeCsv50(),
          onBeforeRowWrite(rowNumber) {
            if (rowNumber === 30) {
              throw new Error('injected failure at row 30');
            }
          },
        }),
      ).rejects.toThrow('injected failure at row 30');
    } finally {
      await access.close();
    }

    // Neither row 1 nor row 29 nor row 30 was committed.
    const row1 = (await h.invoke('contacts.find', {
      slug: 'studio',
      email: 'atomic.01@example.com',
    })) as { contacts: unknown[] };
    const row29 = (await h.invoke('contacts.find', {
      slug: 'studio',
      email: 'atomic.29@example.com',
    })) as { contacts: unknown[] };
    expect(row1.contacts).toHaveLength(0);
    expect(row29.contacts).toHaveLength(0);
  });
});
