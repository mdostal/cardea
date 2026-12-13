// M5.18: whatever is done to the database by hand, the reader drops the bad row, records it once and
// says nothing private.
import { describe, expect, it } from 'vitest';
import { knowledgeOf } from './support.js';

const SECRET = 'vermilion';

describe('M5.18 guarded public knowledge', () => {
  it('fails closed on a bad row', async () => {
    const k = await knowledgeOf();
    const g = k.graph();
    await g.upsertNode({ id: 'faq-good', kind: 'faq', title: 'Good', body: 'Plain answer.', visibility: 'public' });
    await g.upsertNode({ id: 'faq-withdrawn', kind: 'faq', title: 'Old', body: SECRET, visibility: 'public' });
    await g.upsertNode({ id: 'info-secret', kind: 'info', title: 'Secret', body: SECRET });

    const plant = async (id: string, body: string, updatedAt: string) => {
      await k.store.run("insert into kg_public (id, kind, title, body, updated_at) values (?, 'info', 'X', ?, ?)", [
        id,
        body,
        updatedAt,
      ]);
      await k.store.run("insert into kg_public_fts (node_id, title, body) values (?, 'X', ?)", [id, body]);
    };
    // Rows that do not parse, a row copied from a private node, and a row with no node at all.
    await plant('too-long', `${SECRET} `.repeat(1000), '2026-12-01');
    await plant(`bad date ${SECRET}`, SECRET, 'yesterday');
    await plant('info-secret', SECRET, '2026-12-01');
    await plant('from-nowhere', SECRET, '2026-12-01');
    // Visibility changed behind the projection's back, in both directions.
    await k.store.run("update kg_nodes set visibility = 'private' where id = 'faq-withdrawn'");
    await g.upsertNode({ id: 'info-opened', kind: 'info', title: 'Opened', body: SECRET });
    await k.store.run("update kg_nodes set visibility = 'public', provenance = 'summary' where id = 'info-opened'");

    for (let read = 0; read < 3; read++) {
      const reader = k.reader();
      expect((await reader.list()).map((e) => e.id)).toEqual(['faq-good']);
      expect(await reader.search(SECRET)).toEqual([]);
      expect((await reader.search('plain')).map((e) => e.id)).toEqual(['faq-good']);
      for (const id of ['too-long', 'info-secret', 'from-nowhere', 'faq-withdrawn', 'info-opened']) {
        expect(await reader.get(id), id).toBeUndefined();
      }
    }

    const lines = await k.store.all<Record<string, unknown>>(
      "select * from audit_log where kind = 'public_entry_dropped' order by reason, subject_id",
    );
    expect(lines.map((line) => [line.reason, line.subject_id, line.actor, line.receptionist_id])).toEqual([
      ['not_projected', 'faq-withdrawn', 'system', k.store.receptionistId],
      ['not_projected', 'from-nowhere', 'system', k.store.receptionistId],
      ['not_projected', 'info-secret', 'system', k.store.receptionistId],
      ['not_valid', null, 'system', k.store.receptionistId],
      ['not_valid', 'too-long', 'system', k.store.receptionistId],
    ]);
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });

  it('answers empty when the database cannot be read', async () => {
    const k = await knowledgeOf();
    await k.graph().upsertNode({ id: 'faq-good', kind: 'faq', title: 'Good', visibility: 'public' });
    const reader = k.reader();
    await k.store.exec('drop table kg_public');
    expect(await reader.list()).toEqual([]);
    expect(await reader.get('faq-good')).toBeUndefined();
    expect(await reader.search('good')).toEqual([]);
  });

  it('bad rows do not use up the places of a search', async () => {
    const k = await knowledgeOf();
    await k.graph().upsertNode({ id: 'z-good', kind: 'faq', title: 'Parking', body: 'Behind.', visibility: 'public' });
    for (let n = 0; n < 6; n++) {
      await k.store.run("insert into kg_public values (?, 'info', 'Parking', 'Behind.', '2026-12-01')", [`a-${n}`]);
      await k.store.run("insert into kg_public_fts (node_id, title, body) values (?, 'Parking', 'Behind.')", [
        `a-${n}`,
      ]);
    }
    expect((await k.reader().search('parking')).map((e) => e.id)).toEqual(['z-good']);
  });
});
