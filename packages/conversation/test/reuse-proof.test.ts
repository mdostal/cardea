// R0.17 bullet 3: another product builds its own registry from the engine
// alone, with a toy capability and a scope that is not a receptionist.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AdapterDescriptor, createRegistry, createResolver, createScope } from '../src/index.js';
import { spySecrets } from '../src/testing/index.js';

describe('reuse proof (B4.6)', () => {
  it('another product can build its own registry', async () => {
    const shout: AdapterDescriptor<'shout'> = {
      descriptorVersion: 1,
      id: 'shout.upper',
      capability: 'shout',
      title: 'Upper-case shouter',
      summary: 'Turns text into upper case.',
      firstParty: true,
      settingsVersion: 1,
      settingsSchema: z.object({ suffix: z.string() }).strict(),
      secrets: [],
      wizardSteps: [
        { id: 'shout', title: 'Shout', fields: [{ name: 'suffix', label: 'Suffix', kind: 'text', required: true }] },
      ],
      doctor: async () => [{ level: 'ok', message: 'ready' }],
      create: async (scope, settings) => ({
        workspace: scope.id,
        shout: (text: string) => `${text.toUpperCase()}${(settings as { suffix: string }).suffix}`,
      }),
    };
    const registry = createRegistry({ capabilities: ['shout'], adapters: [shout] });
    const resolver = createResolver({
      registry,
      choose: (workspaceId) => ({
        adapterId: 'shout.upper',
        settings: { suffix: workspaceId === 'w1' ? '!' : '?' },
        revision: 'v1',
      }),
      scopeFor: (workspaceId, adapter) =>
        createScope({
          id: workspaceId,
          displayName: `Workspace ${workspaceId}`,
          dir: `workspaces/${workspaceId}/${adapter.id}`,
          secrets: spySecrets(),
        }),
    });
    const w1 = await resolver.get('w1', 'shout');
    const w2 = await resolver.get('w2', 'shout');
    if (!w1.ok || !w2.ok) throw new Error('expected both workspaces to resolve');
    expect((w1.instance as { shout(t: string): string }).shout('hi')).toBe('HI!');
    expect((w2.instance as { shout(t: string): string }).shout('hi')).toBe('HI?');

    // This proof, like the mechanism it exercises, imports nothing from apps/.
    const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    expect(self).not.toMatch(/from ['"][^'"]*apps\//);
  });
});
