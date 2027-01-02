// M5.34: An existing person related as `client` keeps their relation and existing name when an
// import row matches their email with a different name.
import { describe, expect, it } from 'vitest';
import type { ContactImportReport } from '../../../src/knowledge/contact-import/import.js';
import { knowledgeHome } from '../ops-support.js';

describe('M5.34 no relation downgrade', () => {
  it('an import never changes a relation', async () => {
    const h = await knowledgeHome();

    await h.invoke('contacts.add', {
      slug: 'studio',
      kind: 'person',
      name: 'Client Name',
      email: 'client@example.com',
    });
    await h.invoke('contacts.link', {
      slug: 'studio',
      email: 'client@example.com',
      rel: 'relates_to_operator',
      value: 'client',
    });

    const csv = ['Name,Email,Phone', 'Different Name,client@example.com,+13125550199'].join('\n');
    const report = (await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'update.csv', text: csv },
      },
      { confirmed: true },
    )) as ContactImportReport;

    expect(report.added.count).toBe(0);
    expect(report.updated.count + report.skipped.count).toBe(1);

    const shown = (await h.invoke('contacts.show', {
      slug: 'studio',
      email: 'client@example.com',
    })) as { contact: { name: string; phone: string | null; relations: { rel: string; value: string }[] } };

    expect(shown.contact.name).toBe('Client Name');
    expect(shown.contact.phone).toBe('+13125550199');
    expect(shown.contact.relations).toEqual([
      {
        rel: 'relates_to_operator',
        value: 'client',
        valid_from: null,
        valid_to: null,
        status: 'current',
      },
    ]);
  });
});
