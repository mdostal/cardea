import { describe, expect, it } from 'vitest';
import { createBuiltinMemory, createMemoryGraphStorage, normaliseKey } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.6 normalised key lookup', () => {
  it('exact lookup on normalised keys', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv, { graph: createMemoryGraphStorage() });
    const g = memory.graph?.('operator');
    if (g === undefined) throw new Error('expected graph');

    await g.upsertNode({ id: 'contact-1', kind: 'note', title: 'Example Contact' });
    await g.setKeys('contact-1', [
      { kind: 'email', value: 'Alex.River@Example.COM' },
      { kind: 'phone', value: '+1 (303) 555-0199' },
      { kind: 'domain', value: 'Studio.Example.COM.' },
      { kind: 'name', value: '  Alex   River  ' },
    ]);

    expect(normaliseKey('email', 'Alex.River@Example.COM')).toBe('alex.river@example.com');
    expect(normaliseKey('phone', '+1 (303) 555-0199')).toBe('+13035550199');
    expect(normaliseKey('domain', 'Studio.Example.COM.')).toBe('studio.example.com');
    expect(normaliseKey('name', '  Alex   River  ')).toBe('alex river');

    expect((await g.lookup('email', 'alex.river@example.com')).map((n) => n.id)).toEqual(['contact-1']);
    expect((await g.lookup('phone', '1-303-555-0199')).map((n) => n.id)).toEqual(['contact-1']);
    expect((await g.lookup('domain', 'studio.example.com')).map((n) => n.id)).toEqual(['contact-1']);
    expect((await g.lookup('name', 'ALEX RIVER')).map((n) => n.id)).toEqual(['contact-1']);

    // Near misses return nothing.
    expect(await g.lookup('email', 'alex.river@example.org')).toEqual([]);
    expect(await g.lookup('phone', '+13035550198')).toEqual([]);
    expect(await g.lookup('domain', 'example.com')).toEqual([]);
    expect(await g.lookup('name', 'alex')).toEqual([]);
  });
});
