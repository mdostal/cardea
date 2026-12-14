// M5.32: CSV (50 rows with quoted commas, BOM, mixed-case emails) and vCard (20 cards with folded
// lines) import into the knowledge graph as private, external people with relation `imported`,
// findable by email and phone.
import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { ContactImportReport } from '../../../src/knowledge/contact-import/import.js';
import { knowledgeHome } from '../ops-support.js';

function makeCsv50(): string {
  const lines = ['\uFEFFName,Email,Phone,Organization'];
  for (let i = 1; i <= 50; i++) {
    const num = String(i).padStart(2, '0');
    lines.push(`"Example, Person ${num}",Person.${num}@Example.COM,+1-555-555-01${num},"Studio, North ${num}"`);
  }
  return lines.join('\r\n');
}

function makeVcard20(): string {
  const cards: string[] = [];
  for (let i = 1; i <= 20; i++) {
    const num = String(i).padStart(2, '0');
    cards.push(
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:Card Person`,
        `  ${num}`,
        `EMAIL;TYPE=WORK:Card.${num}@Example.ORG`,
        `TEL;TYPE=CELL:+155555502${num}`,
        `ORG:Example Org ${num};Unit`,
        'NOTE:ignored property',
        'END:VCARD',
      ].join('\r\n'),
    );
  }
  return cards.join('\r\n');
}

describe('M5.32 csv and vcard import', () => {
  it('csv and vcard import', async () => {
    const h = await knowledgeHome();

    const csvReport = (await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'people.csv', text: makeCsv50() },
      },
      { confirmed: true },
    )) as ContactImportReport;
    expect(csvReport.format).toBe('csv');
    expect(csvReport.added.count).toBe(50);
    expect(csvReport.added.rows).toHaveLength(20);
    expect(csvReport.conflicts.count).toBe(0);
    expect(csvReport.skipped.count).toBe(0);

    const vcardReport = (await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'cards.vcf', text: makeVcard20() },
      },
      { confirmed: true },
    )) as ContactImportReport;
    expect(vcardReport.format).toBe('vcard');
    expect(vcardReport.added.count).toBe(20);
    expect(vcardReport.added.rows).toHaveLength(20);
    expect(vcardReport.conflicts.count).toBe(0);

    // Check CSV contact by email and phone.
    const csvByEmail = (await h.invoke('contacts.show', {
      slug: 'studio',
      email: 'person.01@example.com',
    })) as { contact: { name: string; email: string; phone: string; relations: { rel: string; value: string }[] } };
    const csvByPhone = (await h.invoke('contacts.show', {
      slug: 'studio',
      phone: '+15555550101',
    })) as { contact: { name: string; email: string; phone: string; relations: { rel: string; value: string }[] } };
    expect(csvByEmail.contact).toEqual(csvByPhone.contact);
    expect(csvByEmail.contact.name).toBe('Example, Person 01');
    expect(csvByEmail.contact.relations.some((r) => r.rel === 'relates_to_operator' && r.value === 'imported')).toBe(
      true,
    );

    // Check vCard contact (with folded FN) by email and phone.
    const vcardByEmail = (await h.invoke('contacts.show', {
      slug: 'studio',
      email: 'card.20@example.org',
    })) as { contact: { name: string; email: string; phone: string; relations: { rel: string; value: string }[] } };
    const vcardByPhone = (await h.invoke('contacts.show', {
      slug: 'studio',
      phone: '+15555550220',
    })) as { contact: { name: string; email: string; phone: string; relations: { rel: string; value: string }[] } };
    expect(vcardByEmail.contact).toEqual(vcardByPhone.contact);
    expect(vcardByEmail.contact.name).toBe('Card Person 20');
    expect(vcardByEmail.contact.relations.some((r) => r.rel === 'relates_to_operator' && r.value === 'imported')).toBe(
      true,
    );

    // Verify all 70 imported people are private and have provenance `external` in the graph.
    const runtime = h.mechanism.open(h.home);
    try {
      const mem = await runtime.resolver.get('studio', 'memory');
      expect(mem.ok).toBe(true);
      if (mem.ok) {
        const memory = mem.instance as MemoryCapability;
        const nodes = (await memory.graph?.('import').listNodes({ kind: 'person', limit: 200 })) ?? [];
        expect(nodes).toHaveLength(70);
        for (const node of nodes) {
          expect(node.visibility).toBe('private');
          expect(node.provenance).toBe('external');
          expect(node.props.operator_relation).toBe('imported');
        }
      }
    } finally {
      await runtime.close();
    }
  });
});
