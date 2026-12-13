// M5.20: a public node the operator did not write is neither projected nor listed for the operator as
// something a caller could hear.
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../../src/adapters/memory/builtin/index.js';
import { coreServices } from '../../../src/core/init.js';
import { createOperationContext } from '../../../src/operations/context.js';
import { operations } from '../../../src/operations/index.js';
import { knowledgeOf } from '../support.js';

const AT = '2026-12-01T10:00:00.000Z';

describe('M5.20 provenance', () => {
  it('only operator-written entries are sayable', async () => {
    const k = await knowledgeOf();
    const storage = createSqliteGraphStorage(k.store);
    for (const provenance of ['transcript', 'summary', 'external', 'operator'] as const) {
      await storage.putNode({
        id: `info-${provenance}`,
        kind: 'info',
        title: `Said by ${provenance}`,
        body: 'The same words.',
        props: {},
        visibility: 'public',
        provenance,
        created_at: AT,
        updated_at: AT,
      });
    }
    const entry = {
      id: 'info-operator',
      kind: 'info',
      title: 'Said by operator',
      body: 'The same words.',
      updated_at: '2026-12-01',
    };
    expect(await k.reader().list()).toEqual([entry]);
    expect(await k.reader().search('same words')).toEqual([entry]);

    // The real service on the same home, which opens its own handle.
    const ctx = createOperationContext({
      home: k.fixture.home,
      via: 'cli',
      services: { ...k.fixture.services, ...coreServices },
    });
    expect(await operations.invoke(ctx, 'knowledge.public', { slug: 'studio' })).toEqual({ entries: [entry] });
  });
});
