import { describe, expect, expectTypeOf, it } from 'vitest';
import { type AdapterSelector, defaultSelector, type SelectorContext } from '../src/index.js';

describe('selector types', () => {
  it('default selector returns the configured adapter', () => {
    const select = defaultSelector('toy.configured');
    expect(select({ scopeId: 'r1', capability: 'toy', sessionId: 's1' })).toEqual({ adapterId: 'toy.configured' });

    // A custom selector compiles against the reserved type and may fall back with undefined.
    const custom: AdapterSelector<'toy'> = (ctx) => (ctx.sessionId === 's-pinned' ? { adapterId: 'toy.a' } : undefined);
    expect(custom({ scopeId: 'r1', capability: 'toy', sessionId: 's-pinned' })).toEqual({ adapterId: 'toy.a' });
    expect(custom({ scopeId: 'r1', capability: 'toy', sessionId: 's-other' })).toBeUndefined();

    // The context carries ids only, never conversation content (D34).
    expectTypeOf<keyof SelectorContext<'toy'>>().toEqualTypeOf<'scopeId' | 'capability' | 'sessionId'>();
  });
});

describe('selector validation (B4.34)', () => {
  it('selector result outside the configured set falls back', async () => {
    const { createRegistry, createResolver } = await import('../src/index.js');
    const { testScope, toyAdapter } = await import('../src/testing/index.js');
    const registry = createRegistry({
      capabilities: ['toy'],
      adapters: [toyAdapter('toy.a'), toyAdapter('toy.b'), toyAdapter('toy.c')],
    });
    const contexts: unknown[] = [];
    const picks: Record<string, string> = { s1: 'toy.b', s2: 'toy.c', s3: 'toy.missing' };
    const selected: string[] = [];
    const resolver = createResolver({
      registry,
      choose: () => ({ adapterId: 'toy.a', settings: {}, revision: 1, sideBySide: { 'toy.b': {} } }),
      scopeFor: (scopeId, adapter) => testScope(scopeId, adapter.id),
      selector: (ctx) => {
        contexts.push(ctx);
        return { adapterId: picks[ctx.sessionId] ?? 'toy.a' };
      },
      onSelect: (_scope, _cap, sessionId, adapterId) => selected.push(`${sessionId}=${adapterId}`),
    });
    const ids = [];
    for (const sessionId of ['s1', 's2', 's3']) {
      const result = await resolver.get('r1', 'toy', { sessionId });
      ids.push(result.ok ? result.adapterId : result.reason);
    }
    // toy.c is registered but not configured for this receptionist; toy.missing is not registered.
    expect(ids).toEqual(['toy.b', 'toy.a', 'toy.a']);
    expect(selected).toEqual(['s1=toy.b', 's2=toy.a', 's3=toy.a']);
    for (const ctx of contexts)
      expect(Object.keys(ctx as object).sort()).toEqual(['capability', 'scopeId', 'sessionId']);
  });
});
