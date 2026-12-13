import { describe, expect, it } from 'vitest';
import { createBuiltinMemory, createMemoryGraphStorage, KnowledgeValidationError } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.7 node validation', () => {
  it('validation table', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });
    const g = memory.graph?.('operator');
    if (g === undefined) throw new Error('expected graph');

    const tooManyProps: Record<string, string> = {};
    for (let i = 0; i < 33; i++) tooManyProps[`k${i}`] = `v${i}`;

    const cases = [
      {
        label: 'unregistered kind',
        input: { id: 'valid-id', kind: 'unknown-kind', title: 'Valid title' },
        expectedField: 'kind',
      },
      {
        label: 'title of 201 characters',
        input: { id: 'valid-id', kind: 'note', title: 'a'.repeat(201) },
        expectedField: 'title',
      },
      {
        label: '33 props',
        input: { id: 'valid-id', kind: 'note', title: 'Valid title', props: tooManyProps },
        expectedField: 'props',
      },
      {
        label: 'id with uppercase letter',
        input: { id: 'Invalid-Id', kind: 'note', title: 'Valid title' },
        expectedField: 'id',
      },
    ];

    for (const c of cases) {
      let caught: unknown;
      try {
        await g.upsertNode(c.input);
      } catch (err) {
        caught = err;
      }
      expect(caught, c.label).toBeInstanceOf(KnowledgeValidationError);
      expect((caught as KnowledgeValidationError).field, c.label).toBe(c.expectedField);
      expect((caught as Error).message, c.label).toContain(c.expectedField);
    }
  });
});
