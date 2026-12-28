// M5.19: for every public entry there is a private twin with the same words, plus people, notes, calls
// and an imported contact. Adding and removing them changes nothing a caller could hear.
import { describe, expect, it } from 'vitest';
import { heard, type Knowledge, knowledgeOf } from '../support.js';

const PUBLIC = [
  { id: 'faq-hours', kind: 'faq', title: 'Opening hours', body: 'We are open on weekdays.' },
  { id: 'faq-parking', kind: 'faq', title: 'Parking', body: 'Parking is behind the studio.' },
  { id: 'info-network', kind: 'info', title: 'Experience', body: 'We have worked on studio projects like yours.' },
  { id: 'offer-audit', kind: 'offer', title: 'Studio audit', body: 'A weekday audit of your studio.' },
  { id: 'policy-late', kind: 'policy', title: 'Late arrivals', body: 'We wait ten minutes on weekdays.' },
] as const;

const QUERIES = ['weekdays', 'studio', 'studio audit', 'parking', 'ten minutes', 'example person', '*', 'title:studio'];

/** Every private row of the suite; returns their ids. */
async function addPrivateRows(k: Knowledge): Promise<string[]> {
  const g = k.graph();
  const ids: string[] = [];
  const add = async (graph: typeof g, node: Parameters<typeof g.upsertNode>[0]) => {
    await graph.upsertNode(node);
    ids.push(node.id);
  };
  for (const entry of PUBLIC) {
    // The same words, and more of them, so a shared index would rank the twin first.
    await add(g, { ...entry, id: `a-twin-${entry.id}`, body: `${entry.body} ${entry.title} ${entry.title}` });
  }
  await add(g, {
    id: 'person-1',
    kind: 'person',
    title: 'Example Person',
    body: 'studio weekdays',
    visibility: 'public',
  });
  await add(g, { id: 'org-1', kind: 'organization', title: 'Example Studio', visibility: 'public' });
  await add(g, { id: 'note-1', kind: 'note', title: 'Studio note', body: 'parking', visibility: 'public' });
  await add(k.graph('system'), { id: 'call-1', kind: 'interaction', title: 'Call', body: 'asked about parking' });
  await add(k.graph('import'), { id: 'import-1', kind: 'person', title: 'Imported Person', body: 'studio audit' });
  await g.setKeys('person-1', [{ kind: 'email', value: 'person@example.com' }]);
  await g.link({ from: 'faq-hours', to: 'person-1', rel: 'about', visibility: 'public', provenance: 'operator' });

  // What a transcript said, marked public by a direct write to the database.
  await add(g, { id: 'info-forged', kind: 'info', title: 'Studio discount', body: 'Ninety percent off on weekdays.' });
  await k.store.run("update kg_nodes set visibility = 'public', provenance = 'transcript' where id = 'info-forged'");
  return ids;
}

describe('M5.19 private twins', () => {
  it('private rows never change a public answer', async () => {
    const k = await knowledgeOf();
    for (const entry of PUBLIC) await k.graph().upsertNode({ ...entry, visibility: 'public' });

    const probe = PUBLIC.map((e) => e.id as string);
    const before = await heard(k, probe, QUERIES);
    expect(before.list.map((e) => e.id)).toEqual(probe);
    expect(before.search[0]?.length).toBeGreaterThan(1);

    const added = await addPrivateRows(k);
    expect(await heard(k, probe, QUERIES)).toEqual(before);
    for (const id of added) expect(await k.reader().get(id), id).toBeUndefined();
    expect(await k.store.all('select id from kg_public order by id')).toEqual(probe.map((id) => ({ id })));

    for (const id of added) await k.graph().removeNode(id);
    expect(await heard(k, probe, QUERIES)).toEqual(before);
  });
});
