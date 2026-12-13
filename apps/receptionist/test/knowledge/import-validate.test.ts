// M5.27 (catalogue case 48): knowledge.import checks the whole file before writing anything; each bad file is refused
// as a whole, and the refusal names the entry and the field.
import { describe, expect, it } from 'vitest';
import { RefusedOperationError } from '../../src/operations/registry.js';
import { faqEntries, importYaml } from './import-support.js';
import { knowledgeHome } from './ops-support.js';

const goodThenBad = (bad: Record<string, unknown>) => importYaml([...faqEntries(3), bad]);

const BOMB = [
  'version: 1',
  'a: &a ["x","x","x","x","x","x","x","x","x"]',
  'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]',
  'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]',
  'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]',
  'entries:',
  '  - {id: faq-1, kind: faq, title: Bomb, body: *d}',
  '',
].join('\n');

const CASES: { name: string; text: string; message: RegExp }[] = [
  {
    name: 'an unknown key',
    text: goodThenBad({ id: 'faq-4', kind: 'faq', title: 'Q', body: 'A', audience: 'everyone' }),
    message: /entry 4 \("faq-4"\): audience: is not a known field/,
  },
  {
    name: 'a body of 4,001 characters',
    text: goodThenBad({ id: 'faq-4', kind: 'faq', title: 'Q', body: 'x'.repeat(4001) }),
    message: /entry 4 \("faq-4"\): body: /,
  },
  {
    name: 'a duplicate id',
    text: goodThenBad({ id: 'faq-2', kind: 'faq', title: 'Again', body: 'A' }),
    message: /entry 4 \("faq-2"\): id: duplicates entry 2/,
  },
  {
    name: 'a YAML anchor bomb',
    text: BOMB,
    message: /bad\.yaml:2:4: an anchor is not allowed/,
  },
  {
    name: 'a tag that is not a string',
    text: goodThenBad({ id: 'faq-4', kind: 'faq', title: 'Q', body: 'A', tags: ['ok', 7] }),
    message: /entry 4 \("faq-4"\): tags\.1: /,
  },
];

describe('M5.27 file is validated before any write', () => {
  for (const testCase of CASES) {
    it(`refuses the whole file for ${testCase.name}, naming the entry and field`, async () => {
      const h = await knowledgeHome();
      const run = h.invoke('knowledge.import', { slug: 'studio', file: { name: 'bad.yaml', text: testCase.text } });
      await expect(run).rejects.toBeInstanceOf(RefusedOperationError);
      await expect(run).rejects.toThrow(testCase.message);
      await expect(run).rejects.toThrow(/Nothing was imported/);
      const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as { entries: unknown[] };
      expect(listed.entries).toEqual([]);
    });
  }

  it('the 4,000-character body is the largest accepted', async () => {
    const h = await knowledgeHome();
    const text = importYaml([{ id: 'long', kind: 'info', title: 'Long', body: 'x'.repeat(4000) }]);
    const result = (await h.invoke('knowledge.import', { slug: 'studio', file: { name: 'ok.yaml', text } })) as {
      added: string[];
    };
    expect(result.added).toEqual(['long']);
  });

  it('a dry run of a bad file is refused the same way', async () => {
    const h = await knowledgeHome();
    await expect(
      h.invoke('knowledge.import', {
        slug: 'studio',
        file: { name: 'bad.yaml', text: goodThenBad({ id: 'faq-2', kind: 'faq', title: 'Again', body: 'A' }) },
        dry_run: true,
      }),
    ).rejects.toThrow(/duplicates entry 2/);
  });
});
