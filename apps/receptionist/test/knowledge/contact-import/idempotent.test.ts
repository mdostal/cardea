// M5.33: Importing the same file twice adds nothing on the second run; `--dry-run` leaves the
// database file byte-identical before and after.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContactImportReport } from '../../../src/knowledge/contact-import/import.js';
import { knowledgeHome } from '../ops-support.js';

const CSV = [
  'Name,Email,Phone',
  'Alex Example,alex@example.com,+13125550101',
  'Blair Example,blair@example.com,+13125550102',
].join('\n');

describe('M5.33 idempotent and dry-run', () => {
  it('second run and dry run change nothing', async () => {
    const h = await knowledgeHome();
    const dbPath = join(h.home, 'receptionists', 'studio', 'cardea.db');

    // Trigger one-time store initialisation (contact salt + kv move) before measuring dry-run bytes.
    await h.invoke('contacts.find', { slug: 'studio', email: 'nobody@example.com' });

    // Dry run before any import: database bytes must be identical before and after.
    const beforeDry = readFileSync(dbPath);
    const dryReport = (await h.invoke('contacts.import', {
      slug: 'studio',
      file: { name: 'contacts.csv', text: CSV },
      dry_run: true,
    })) as ContactImportReport;
    const afterDry = readFileSync(dbPath);
    expect(afterDry.equals(beforeDry)).toBe(true);
    expect(dryReport.dry_run).toBe(true);
    expect(dryReport.added.count).toBe(2);

    // Real import.
    const first = (await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'contacts.csv', text: CSV },
      },
      { confirmed: true },
    )) as ContactImportReport;
    expect(first.added.count).toBe(2);
    expect(first.skipped.count).toBe(0);

    // Second import of the same file adds nothing.
    const second = (await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'contacts.csv', text: CSV },
      },
      { confirmed: true },
    )) as ContactImportReport;
    expect(second.added.count).toBe(0);
    expect(second.updated.count).toBe(0);
    expect(second.skipped.count).toBe(2);
    expect(second.skipped.reasons.duplicate).toBe(2);
  });
});
