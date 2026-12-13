// M5.17: the projection holds exactly the public, operator-written entries of the kinds a caller may hear.
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PublicEntrySchema } from '@cardea/conversation/public';
import { describe, expect, it } from 'vitest';
import { listSourceFiles } from '../../../../test/support/source-scan.js';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { APPLICATION_NODE_KINDS } from '../../src/knowledge/kinds.js';
import { project } from '../../src/knowledge/projection.js';
import { knowledgeOf } from './support.js';

const AT = '2026-12-01T10:00:00.000Z';
const KINDS = [...APPLICATION_NODE_KINDS, 'note'];
const PROVENANCES = ['operator', 'transcript', 'summary', 'external'] as const;

describe('M5.17 public projection', () => {
  it('projection table', async () => {
    const k = await knowledgeOf();
    const storage = createSqliteGraphStorage(k.store);
    for (const kind of KINDS) {
      for (const visibility of ['public', 'private'] as const) {
        for (const provenance of PROVENANCES) {
          await storage.putNode({
            id: `${kind}-${visibility}-${provenance}`,
            kind,
            title: `A ${kind}`,
            body: 'Some text.',
            props: {},
            visibility,
            provenance,
            created_at: AT,
            updated_at: AT,
          });
        }
      }
    }
    const rows = await k.store.all<Record<string, unknown>>(
      'select id, kind, title, body, updated_at from kg_public order by id',
    );
    expect(rows.map((row) => [row.id, row.kind])).toEqual([
      ['faq-public-operator', 'faq'],
      ['info-public-operator', 'info'],
      ['offer-public-operator', 'offer'],
      ['policy-public-operator', 'info'],
    ]);
    for (const row of rows) expect(PublicEntrySchema.safeParse({ ...row }).success).toBe(true);
    const indexed = await k.store.all<{ id: string }>('select node_id as id from kg_public_fts order by node_id');
    expect(indexed.map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('needs every condition', () => {
    const node = {
      id: 'faq-hours',
      kind: 'faq',
      title: 'Opening hours',
      body: 'Weekdays.',
      visibility: 'public',
      provenance: 'operator',
      updated_at: AT,
    };
    expect(project(node)).toEqual({
      id: 'faq-hours',
      kind: 'faq',
      title: 'Opening hours',
      body: 'Weekdays.',
      updated_at: '2026-12-01',
    });
    for (const change of [
      { visibility: 'private' },
      { visibility: 'PUBLIC' },
      { visibility: undefined },
      { provenance: 'external' },
      { provenance: undefined },
      { kind: 'person' },
      { kind: 'organization' },
      { kind: 'note' },
      { kind: 'constructor' },
      { contactId: 'ct_1' },
      { id: 'Not A Slug' },
      { title: 'x'.repeat(201) },
      { updated_at: 'yesterday' },
    ]) {
      expect(project({ ...node, ...change }), JSON.stringify(change)).toBeUndefined();
    }
  });

  it('follows every change of a node', async () => {
    const k = await knowledgeOf();
    const g = k.graph();
    const node = { id: 'offer-audit', kind: 'offer', title: 'Audit', body: 'A short audit.' } as const;
    const ids = async () => (await k.reader().list()).map((e) => e.id);

    await g.upsertNode({ ...node, visibility: 'public' });
    expect(await ids()).toEqual(['offer-audit']);
    await g.upsertNode({ ...node, body: 'A thorough audit.', visibility: 'public' });
    expect((await k.reader().get('offer-audit'))?.body).toBe('A thorough audit.');
    expect(await k.reader().search('short')).toEqual([]);
    expect((await k.reader().search('thorough')).map((e) => e.id)).toEqual(['offer-audit']);

    await g.upsertNode({ ...node, visibility: 'private' });
    expect(await ids()).toEqual([]);
    expect(await k.reader().search('audit')).toEqual([]);

    await g.upsertNode({ ...node, visibility: 'public' });
    // Rewritten by an import it is no longer the operator's word.
    await k.graph('import').upsertNode({ ...node, visibility: 'public' });
    expect(await ids()).toEqual([]);

    await g.upsertNode({ ...node, visibility: 'public' });
    await g.removeNode('offer-audit');
    expect(await ids()).toEqual([]);
    expect(await k.store.all('select * from kg_public_fts')).toEqual([]);
  });

  it('a record stored with put is projected by the same rule', async () => {
    const k = await knowledgeOf();
    const entry = { id: 'faq-hours', kind: 'faq', title: 'Hours', body: 'Weekdays.', updated_at: '2026-12-01' };
    const asPublic = { visibility: 'public', provenance: 'operator' } as const;
    const ids = async () => (await k.reader().list()).map((e) => e.id);

    await k.memory.put('hours', entry, asPublic);
    expect(await ids()).toEqual(['faq-hours']);
    // The same record under a new id takes the old entry with it.
    await k.memory.put('hours', { ...entry, id: 'faq-times' }, asPublic);
    expect(await ids()).toEqual(['faq-times']);
    await k.memory.put('hours', { ...entry, id: 'faq-times' }, { visibility: 'private' });
    expect(await ids()).toEqual([]);
    await k.memory.put('hours', entry, { visibility: 'public', provenance: 'transcript' });
    expect(await ids()).toEqual([]);

    // An entry the operator keeps in the graph is not replaced or removed by a record with its id.
    await k.graph().upsertNode({ id: 'faq-parking', kind: 'faq', title: 'Parking', visibility: 'public' });
    await k.memory.put('faq-parking', { ...entry, id: 'faq-parking' }, { visibility: 'public' });
    await k.memory.put('faq-parking', 'anything', { visibility: 'private' });
    expect((await k.reader().get('faq-parking'))?.title).toBe('Parking');
  });

  it('has one writer', async () => {
    const src = fileURLToPath(new URL('../../src', import.meta.url));
    const writers = listSourceFiles(src)
      .filter((file) => /(insert\s+into|update|replace\s+into)\s+kg_public/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(src, file));
    expect(writers).toEqual(['knowledge/projection.ts']);

    const k = await knowledgeOf();
    await expect(createSqliteGraphStorage(k.store).indexText('public', 'x', 'x', 'x')).rejects.toThrow(
      'written only by the projection',
    );
  });
});
