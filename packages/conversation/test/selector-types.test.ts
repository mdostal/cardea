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
