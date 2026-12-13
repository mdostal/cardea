// M5.22: the projection is a copy, so it can always be made again from the nodes.
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { coreServices, publicKnowledgeFindings } from '../../src/core/init.js';
import { projectionIsCurrent, rebuildProjection } from '../../src/knowledge/projection.js';
import { operations } from '../../src/operations/index.js';
import { type Knowledge, knowledgeOf } from './support.js';

const tables = async (k: Knowledge) => ({
  rows: await k.store.all('select * from kg_public order by id'),
  index: await k.store.all('select node_id, title, body from kg_public_fts order by node_id'),
});

/** Runs `cardea <argv>` with the real public-knowledge services. */
async function cardea(k: Knowledge, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  let code = 0;
  const program = createProgram({
    registry: operations,
    services: { ...k.fixture.services, ...coreServices, doctor: async (home) => publicKnowledgeFindings(home) },
    env: { CARDEA_HOME: k.fixture.home },
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    setExitCode: (value) => {
      code = value;
    },
  });
  await program.parseAsync(argv, { from: 'user' });
  return { out: out.join(''), err: err.join(''), code };
}

describe('M5.22 rebuilding the projection', () => {
  it('projection can be rebuilt', async () => {
    const k = await knowledgeOf();
    const g = k.graph();
    await g.upsertNode({ id: 'faq-hours', kind: 'faq', title: 'Hours', body: 'Weekdays.', visibility: 'public' });
    await g.upsertNode({
      id: 'offer-audit',
      kind: 'offer',
      title: 'Audit',
      body: 'A short audit.',
      visibility: 'public',
    });
    await g.upsertNode({ id: 'info-private', kind: 'info', title: 'Private', body: 'Not for callers.' });
    const fresh = await tables(k);
    expect(fresh.rows).toHaveLength(2);
    expect(JSON.parse((await cardea(k, 'doctor', '--json')).out)).toEqual([]);

    await k.store.exec('delete from kg_public; delete from kg_public_fts;');
    const checked = JSON.parse((await cardea(k, 'doctor', '--json')).out);
    expect(checked).toEqual([
      expect.objectContaining({ level: 'warn', fix: 'Run cardea doctor --fix to rebuild it.' }),
    ]);
    // Checking changes nothing.
    expect((await tables(k)).rows).toEqual([]);

    const fixed = await cardea(k, 'doctor', '--fix', '--json');
    expect(fixed).toMatchObject({ err: '', code: 0 });
    expect(JSON.parse(fixed.out)).toEqual([
      { level: 'ok', message: 'studio: rebuilt the public knowledge: 2 entries, 0 before.' },
    ]);
    expect(await tables(k)).toEqual(fresh);
    expect(JSON.parse((await cardea(k, 'doctor', '--fix', '--json')).out)[0].message).toContain('was up to date');

    const listed = JSON.parse((await cardea(k, 'knowledge', 'public', 'studio', '--json')).out);
    expect(listed.entries.map((e: { id: string }) => e.id)).toEqual(['faq-hours', 'offer-audit']);
  });

  it('removes what the nodes do not give, and sees a damaged index', async () => {
    const k = await knowledgeOf();
    await k
      .graph()
      .upsertNode({ id: 'faq-hours', kind: 'faq', title: 'Hours', body: 'Weekdays.', visibility: 'public' });
    const fresh = await tables(k);
    await k.store.run("insert into kg_public values ('planted', 'info', 'X', 'planted', '2026-12-01')");
    expect(await projectionIsCurrent(k.store)).toBe(false);
    expect(await rebuildProjection(k.store)).toEqual({ before: 2, after: 1 });
    expect(await tables(k)).toEqual(fresh);

    await k.store.run("insert into kg_public_fts (node_id, title, body) values ('faq-hours', 'Hours', 'Weekdays.')");
    expect(await projectionIsCurrent(k.store)).toBe(false);
    await rebuildProjection(k.store);
    expect(await projectionIsCurrent(k.store)).toBe(true);
  });
});
