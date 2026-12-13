// M5.29: with a memory adapter that keeps no knowledge graph, a contacts write is a plain refusal naming
// the adapter, while a knowledge write still succeeds in the receptionist's own built-in store.
import { describe, expect, it } from 'vitest';
import { RefusedOperationError } from '../../src/operations/registry.js';
import { knowledgeHome, NO_GRAPH_ID } from './ops-support.js';

describe('M5.29 missing feature is a plain refusal', () => {
  it('refuses contacts writes and reads with "not supported by <id>" and keeps knowledge working', async () => {
    const h = await knowledgeHome(NO_GRAPH_ID);

    const write = h.invoke('contacts.add', { slug: 'studio', name: 'Sam Example', email: 'sam@example.com' });
    await expect(write).rejects.toBeInstanceOf(RefusedOperationError);
    await expect(write).rejects.toThrow(`not supported by ${NO_GRAPH_ID}`);
    await expect(
      h.invoke('contacts.link', {
        slug: 'studio',
        email: 'sam@example.com',
        rel: 'relates_to_operator',
        value: 'client',
      }),
    ).rejects.toThrow(`not supported by ${NO_GRAPH_ID}`);
    await expect(h.invoke('contacts.find', { slug: 'studio', email: 'sam@example.com' })).rejects.toThrow(
      `not supported by ${NO_GRAPH_ID}`,
    );

    const added = (await h.invoke('knowledge.add', {
      slug: 'studio',
      kind: 'info',
      title: 'Founded',
      body: 'Founded in 2020.',
    })) as { entry: { id: string; provenance: string } };
    expect(added.entry).toMatchObject({ id: 'founded', provenance: 'operator' });
    const listed = (await h.invoke('knowledge.list', { slug: 'studio' })) as { entries: { id: string }[] };
    expect(listed.entries.map((entry) => entry.id)).toEqual(['founded']);
  });

  it('the CLI prints the refusal and exits non-zero', async () => {
    const h = await knowledgeHome(NO_GRAPH_ID);
    const run = await h.run(['contacts', 'add', 'studio', '--name', 'Sam Example', '--email', 'sam@example.com']);
    expect(run.code).not.toBe(0);
    expect(run.err).toContain(`not supported by ${NO_GRAPH_ID}`);
  });
});
