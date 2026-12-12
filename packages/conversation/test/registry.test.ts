import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AdapterDescriptor, createRegistry, defaultSelector } from '../src/index.js';

function toyAdapter(id: `toy.${string}`): AdapterDescriptor<'toy'> {
  return {
    descriptorVersion: 1,
    id,
    capability: 'toy',
    title: `Toy ${id}`,
    summary: 'A toy adapter for tests.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.object({}).strict(),
    secrets: [],
    wizardSteps: [],
    doctor: async () => [],
    create: async () => ({}),
  };
}

describe('registry skeleton', () => {
  it('unknown descriptor version is rejected', () => {
    const wrong = { ...toyAdapter('toy.wrong'), descriptorVersion: 2 } as unknown as AdapterDescriptor<string>;
    expect(() => createRegistry({ capabilities: ['toy'], adapters: [wrong] })).toThrow(/toy\.wrong/);

    const { descriptorVersion: _dropped, ...rest } = toyAdapter('toy.missing');
    const missing = rest as unknown as AdapterDescriptor<string>;
    expect(() => createRegistry({ capabilities: ['toy'], adapters: [toyAdapter('toy.ok'), missing] })).toThrow(
      /toy\.missing/,
    );
  });

  it('two adapters side by side, one active', () => {
    const registry = createRegistry({ capabilities: ['toy'], adapters: [toyAdapter('toy.a'), toyAdapter('toy.b')] });
    expect(registry.byCapability('toy').map((descriptor) => descriptor.id)).toEqual(['toy.a', 'toy.b']);
    expect(registry.byCapability('other')).toEqual([]);

    const select = defaultSelector('toy.b');
    expect(select({ scopeId: 'r1', capability: 'toy', sessionId: 's1' })).toEqual({ adapterId: 'toy.b' });
    expect(select({ scopeId: 'r2', capability: 'toy', sessionId: 's2' })).toEqual({ adapterId: 'toy.b' });
  });
});
