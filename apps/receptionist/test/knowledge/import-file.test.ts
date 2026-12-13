// M5.26: knowledge.import adds every entry of a file, is idempotent by id on a rerun, --prune removes
// only the entries an earlier import of the same file name held, and --dry-run never writes.
import { describe, expect, it } from 'vitest';
import { faqEntries, importYaml } from './import-support.js';
import { type KnowledgeHome, knowledgeHome } from './ops-support.js';

interface ImportResult {
  dry_run: boolean;
  added: string[];
  updated: string[];
  unchanged: string[];
  removed: string[];
  made_public: string[];
}

const importFile = (h: KnowledgeHome, name: string, text: string, extra: Record<string, unknown> = {}) =>
  h.invoke(
    'knowledge.import',
    { slug: 'studio', file: { name, text }, ...extra },
    { confirmed: extra.prune === true },
  ) as Promise<ImportResult>;

async function listedIds(h: KnowledgeHome): Promise<string[]> {
  const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as { entries: { id: string }[] };
  return listed.entries.map((entry) => entry.id).sort();
}

describe('M5.26 import is idempotent', () => {
  it('adds 10, a rerun changes nothing, and --prune removes the 2 entries the file dropped', async () => {
    const h = await knowledgeHome();
    const ten = importYaml(faqEntries(10));

    const first = await importFile(h, 'faq.yaml', ten);
    expect(first.added).toHaveLength(10);
    expect(first.updated).toEqual([]);
    expect(await listedIds(h)).toHaveLength(10);

    const again = await importFile(h, 'faq.yaml', ten);
    expect(again.added).toEqual([]);
    expect(again.updated).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(again.unchanged).toHaveLength(10);

    // An entry typed by the operator and one from another file are never pruned.
    await h.invoke('knowledge.add', { slug: 'studio', kind: 'info', title: 'Founded', body: 'In 2020.' });
    await importFile(
      h,
      'offers.yaml',
      importYaml([{ id: 'offer-1', kind: 'offer', title: 'Audit', body: 'An audit.' }]),
    );

    const eight = importYaml(faqEntries(8));
    const pruned = await importFile(h, 'faq.yaml', eight, { prune: true });
    expect(pruned.removed.sort()).toEqual(['faq-10', 'faq-9']);
    expect(pruned.added).toEqual([]);
    const ids = await listedIds(h);
    expect(ids).toHaveLength(10);
    expect(ids).toContain('founded');
    expect(ids).toContain('offer-1');
    expect(ids).not.toContain('faq-9');
  });

  it('updates an entry whose text changed in the file, by id', async () => {
    const h = await knowledgeHome();
    await importFile(h, 'faq.yaml', importYaml(faqEntries(3)));
    const changed = faqEntries(3);
    changed[1] = { ...changed[1], body: 'A better answer.' } as (typeof changed)[number];
    const result = await importFile(h, 'faq.yaml', importYaml(changed));
    expect(result.updated).toEqual(['faq-2']);
    expect(result.unchanged.sort()).toEqual(['faq-1', 'faq-3']);
    const shown = (await h.invoke('knowledge.show', { slug: 'studio', id: 'faq-2' })) as { entry: { body: string } };
    expect(shown.entry.body).toBe('A better answer.');
  });

  it('--dry-run reports the plan and never writes, with or without --prune', async () => {
    const h = await knowledgeHome();
    const planned = await importFile(h, 'faq.yaml', importYaml(faqEntries(10)), { dry_run: true });
    expect(planned.dry_run).toBe(true);
    expect(planned.added).toHaveLength(10);
    expect(await listedIds(h)).toEqual([]);

    await importFile(h, 'faq.yaml', importYaml(faqEntries(10)));
    const prunePlan = await importFile(h, 'faq.yaml', importYaml(faqEntries(8)), { dry_run: true, prune: true });
    expect(prunePlan.removed.sort()).toEqual(['faq-10', 'faq-9']);
    expect(await listedIds(h)).toHaveLength(10);

    const publicPlan = await importFile(
      h,
      'faq.yaml',
      importYaml([{ id: 'faq-1', kind: 'faq', title: 'Question 1', body: 'Answer number 1.', public: true }]),
      { dry_run: true },
    );
    expect(publicPlan.made_public).toEqual(['faq-1']);
    expect(await h.publicIds()).toEqual([]);
  });

  it('a file that makes an entry public is approval-required for API callers and writes nothing', async () => {
    const h = await knowledgeHome();
    const text = importYaml([{ id: 'hours', kind: 'faq', title: 'Hours', body: 'Nine to five.', public: true }]);
    await expect(
      h.invoke(
        'knowledge.import',
        { slug: 'studio', file: { name: 'pub.yaml', text } },
        { via: 'api', confirmed: true },
      ),
    ).rejects.toThrow(/approval-required/);
    expect(await listedIds(h)).toEqual([]);

    await h.invoke(
      'knowledge.import',
      { slug: 'studio', file: { name: 'pub.yaml', text } },
      { via: 'cli', confirmedVia: 'prompt', confirmed: true },
    );
    expect(await h.publicIds()).toEqual(['kn-hours']);
  });

  it('the CLI reads the file from disk', async () => {
    const h = await knowledgeHome();
    const { writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const path = join(h.home, 'faq.yaml');
    await writeFile(path, importYaml(faqEntries(2)));
    const run = await h.run(['knowledge', 'import', 'studio', path]);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(await listedIds(h)).toEqual(['faq-1', 'faq-2']);
  });
});
