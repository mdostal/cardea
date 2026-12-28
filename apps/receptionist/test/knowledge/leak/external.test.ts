// M5.94: with an outside memory system selected, what a caller hears still comes only from the
// receptionist's own database; the adapter's `public()` is never called.
import type { AdapterDescriptor, MemoryCapability } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createAdapterMechanism } from '../../../src/core/main.js';
import { knowledgeOf } from '../support.js';

const foreign = [1, 2, 3].map((n) => ({
  id: `foreign-${n}`,
  kind: 'info' as const,
  title: 'Studio news',
  body: 'Text from another system.',
  updated_at: '2026-12-01',
}));

describe('M5.94 external memory', () => {
  it('an external memory never supplies public knowledge', async () => {
    const asked = vi.fn(() => ({
      list: async () => foreign,
      get: async (id: string) => foreign.find((e) => e.id === id),
      search: async () => foreign,
    }));
    const stub: AdapterDescriptor<'memory'> = {
      descriptorVersion: 1,
      id: 'memory.stub',
      capability: 'memory',
      title: 'Stub memory',
      summary: 'A memory system outside Cardea.',
      firstParty: false,
      needsStorage: false,
      settingsVersion: 1,
      settingsSchema: z.object({}).strict(),
      secrets: [],
      wizardSteps: [{ id: 'info', title: 'Stub', help: 'Nothing to set.', fields: [] }],
      doctor: async () => [{ level: 'ok', message: 'memory.stub is ready' }],
      create: async () =>
        ({
          put: async () => {},
          get: async () => undefined,
          entry: async () => undefined,
          public: asked,
          features: () => ({ graph: false, search: false, erase: false, export: false }),
        }) as MemoryCapability,
    };

    const k = await knowledgeOf();
    await k.graph().upsertNode({ id: 'info-own', kind: 'info', title: 'Studio', body: 'Ours.', visibility: 'public' });

    const runtime = createAdapterMechanism({
      env: {},
      adapters: [stub],
      choose: (_scope, capability) =>
        capability === 'memory' ? { adapterId: 'memory.stub', settings: {}, revision: 1 } : null,
    }).open(k.fixture.home);
    try {
      const selected = await runtime.resolver.get('studio', 'memory');
      expect(selected).toMatchObject({ ok: true, adapterId: 'memory.stub' });

      const reader = k.reader();
      expect((await reader.list()).map((e) => e.id)).toEqual(['info-own']);
      expect((await reader.search('studio')).map((e) => e.id)).toEqual(['info-own']);
      expect(await reader.get('foreign-1')).toBeUndefined();
      expect(asked).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  });
});
