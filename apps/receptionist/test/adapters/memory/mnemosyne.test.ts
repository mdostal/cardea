// M6.70, M6.71, conformance, wizard discovery, and memory.move tests for `memory.mnemosyne`.
import { createRegistry } from '@cardea/conversation';
import {
  createBuiltinMemory,
  createMemoryConversationStorage,
  createMemoryGraphStorage,
} from '@cardea/conversation/public';
import { createInMemoryStorage, type MemoryFixture, memoryConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { MEMORY_SAMPLES } from '../../../../../packages/conversation/test/support/memory-samples.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { createMnemosyneMemoryAdapter, MEMORY_MNEMOSYNE_ID } from '../../../src/adapters/memory/mnemosyne/index.js';
import { moveMemoryRecords } from '../../../src/core/memory-move.js';
import { buildWizardPlan, type TypePreset } from '../../../src/wizard/plan.js';
import { createFixtureMnemosyneServer } from '../../support/mnemosyne-fixture.js';

describe('mnemosyne adapter passes conformance', () => {
  memoryConformance(
    {
      id: MEMORY_MNEMOSYNE_ID,
      create: async (): Promise<MemoryFixture> => {
        const server = createFixtureMnemosyneServer();
        const spaceId = 'install-conformance';
        const keys = new Map<string, string>();
        return {
          publicEmpty: true,
          async open(scopeId) {
            let key = keys.get(scopeId);
            if (key === undefined) {
              key = server.issueKey(spaceId, ['company', `receptionist:${scopeId}`]);
              keys.set(scopeId, key);
            }
            return createMnemosyneMemoryAdapter({
              scopeId,
              client: server.connect(spaceId, key),
              defaultLevel: `receptionist:${scopeId}`,
            });
          },
          async rewriteStored(_scopeId, fn) {
            server.rewriteSpace(spaceId, fn);
          },
        };
      },
    },
    vitest,
    MEMORY_SAMPLES,
  );
});

describe('M6.70 Mnemosyne install-space and knowledge-level isolation', () => {
  it('blocks reading another install space and levels outside the receptionist key by any method', async () => {
    const server = createFixtureMnemosyneServer();

    // Install A has two receptionists: sales (levels: company, role:sales, receptionist:sales)
    // and support (levels: company, role:support, receptionist:support).
    const salesKey = server.issueKey('install-a', ['company', 'role:sales', 'receptionist:sales']);
    const supportKey = server.issueKey('install-a', ['company', 'role:support', 'receptionist:support']);
    // Install B has its own completely separate space.
    const otherInstallKey = server.issueKey('install-b', ['company', 'role:sales', 'receptionist:sales']);

    const sales = createMnemosyneMemoryAdapter({
      scopeId: 'sales',
      client: server.connect('install-a', salesKey),
      defaultLevel: 'receptionist:sales',
    });
    const support = createMnemosyneMemoryAdapter({
      scopeId: 'support',
      client: server.connect('install-a', supportKey),
      defaultLevel: 'receptionist:support',
    });
    const otherInstall = createMnemosyneMemoryAdapter({
      scopeId: 'sales',
      client: server.connect('install-b', otherInstallKey),
      defaultLevel: 'receptionist:sales',
    });

    const contact = { contactId: 'contact-iso-1', assurance: 'carrier_attested' as const };

    // Sales writes a card, a graph node + key, and a conversation in its own level.
    await sales.put('card', { name: 'Alex Example', note: 'VIP enterprise deal' }, { contact, provenance: 'summary' });
    const salesGraph = sales.graph?.('operator');
    if (salesGraph === undefined) throw new Error('expected graph');
    await salesGraph.upsertNode({
      id: 'person-iso-1',
      kind: 'person',
      title: 'Alex Example',
      body: 'Enterprise buyer for Example Corp',
      contactId: contact.contactId,
    });
    await salesGraph.setKeys('person-iso-1', [{ kind: 'email', value: 'alex@example.com' }]);
    await sales.putConversation?.(contact, {
      conversationId: 'conv-sales-1',
      startedAt: '2026-04-01T10:00:00Z',
      channel: 'phone',
      turns: [{ role: 'party', text: 'Our enterprise renewal code is DELTA-99.' }],
    });

    // Support (same install, different level) cannot read sales-level data by any method.
    expect(await support.get('card', { contact })).toBeUndefined();
    expect(await support.entry('card', { contact })).toBeUndefined();
    expect(await support.recall?.(contact, 'DELTA-99')).toEqual([]);
    const supportGraph = support.graph?.('operator');
    if (supportGraph === undefined) throw new Error('expected graph');
    expect(await supportGraph.getNode('person-iso-1')).toBeUndefined();
    expect(await supportGraph.listNodes()).toEqual([]);
    expect(await supportGraph.lookup('email', 'alex@example.com')).toEqual([]);
    expect(await supportGraph.search('Enterprise')).toEqual([]);
    const supportExport: unknown[] = [];
    for await (const rec of support.export?.() ?? []) supportExport.push(rec);
    expect(supportExport).toEqual([]);

    // Another install cannot read install-a data by any method even with the same receptionist slug.
    expect(await otherInstall.get('card', { contact })).toBeUndefined();
    expect(await otherInstall.entry('card', { contact })).toBeUndefined();
    expect(await otherInstall.recall?.(contact, 'DELTA-99')).toEqual([]);
    const otherGraph = otherInstall.graph?.('operator');
    if (otherGraph === undefined) throw new Error('expected graph');
    expect(await otherGraph.getNode('person-iso-1')).toBeUndefined();
    expect(await otherGraph.listNodes()).toEqual([]);
    expect(await otherGraph.lookup('email', 'alex@example.com')).toEqual([]);
    expect(await otherGraph.search('Enterprise')).toEqual([]);
    const otherExport: unknown[] = [];
    for await (const rec of otherInstall.export?.() ?? []) otherExport.push(rec);
    expect(otherExport).toEqual([]);
  });
});

describe('M6.71 Mnemosyne multi-layer forget', () => {
  it('removes a person in every layer with counts for each layer and leaves no search hits', async () => {
    const server = createFixtureMnemosyneServer();
    const key = server.issueKey('install-forget', ['company', 'receptionist:studio']);
    const memory = createMnemosyneMemoryAdapter({
      scopeId: 'studio',
      client: server.connect('install-forget', key),
      defaultLevel: 'receptionist:studio',
    });

    const contact = { contactId: 'contact-forget-1', assurance: 'carrier_attested' as const };
    await memory.put('card', { name: 'Jordan Example' }, { contact, provenance: 'summary' });
    await memory.put('last_call', { summary: 'Asked about custom oak desk' }, { contact, provenance: 'summary' });

    const g = memory.graph?.('operator');
    if (g === undefined) throw new Error('expected graph');
    await g.upsertNode({
      id: 'person-forget-1',
      kind: 'person',
      title: 'Jordan Example',
      body: 'Custom oak desk customer',
      contactId: contact.contactId,
    });
    await g.upsertNode({
      id: 'org-example-1',
      kind: 'organization',
      title: 'Example Works',
    });
    await g.setKeys('person-forget-1', [
      { kind: 'email', value: 'jordan@example.com' },
      { kind: 'phone', value: '+13035550142' },
    ]);
    await g.link({
      from: 'person-forget-1',
      to: 'org-example-1',
      rel: 'works_at',
      visibility: 'private',
      provenance: 'operator',
    });

    await memory.putConversation?.(contact, {
      conversationId: 'conv-forget-1',
      startedAt: '2026-04-02T11:00:00Z',
      channel: 'phone',
      turns: [{ role: 'party', text: 'Please deliver the custom oak desk on Friday.' }],
    });

    const report = await memory.forget?.(contact.contactId);
    expect(report).toEqual({
      contactId: contact.contactId,
      nodesRemoved: 1,
      keysRemoved: 2,
      edgesRemoved: 1,
      recordsRemoved: 2,
      conversationsRemoved: 1,
    });

    // Nothing remains in any layer or search.
    expect(await memory.get('card', { contact })).toBeUndefined();
    expect(await memory.get('last_call', { contact })).toBeUndefined();
    expect(await memory.recall?.(contact, 'oak desk')).toEqual([]);
    expect(await g.getNode('person-forget-1')).toBeUndefined();
    expect(await g.lookup('email', 'jordan@example.com')).toEqual([]);
    expect(await g.search('Jordan')).toEqual([]);
    // Unrelated org node stays intact.
    expect(await g.getNode('org-example-1')).toBeDefined();
  });
});

describe('Mnemosyne wizard suggestion and memory.move', () => {
  it('suggests memory.mnemosyne when running and keeps memory.builtin when not (D9)', () => {
    const registry = createRegistry({
      capabilities: [...new Set(ADAPTERS.map((a) => a.capability))],
      adapters: ADAPTERS,
    });
    const preset: TypePreset = {
      id: 'incoming-calls',
      title: 'Incoming calls',
      level: 'basic',
      records: false,
      asks: [{ capability: 'memory', required: true }],
    };

    const withoutMnemosyne = buildWizardPlan(registry, preset, {});
    const memStepDefault = withoutMnemosyne.steps.find((s) => s.id === 'adapters.memory');
    expect(memStepDefault?.fields[0]?.choices?.[0]).toBe('memory.builtin');

    const withMnemosyne = buildWizardPlan(registry, preset, {}, undefined, { mnemosyneSpaces: true });
    const memStepRunning = withMnemosyne.steps.find((s) => s.id === 'adapters.memory');
    expect(memStepRunning?.fields[0]?.choices?.[0]).toBe(MEMORY_MNEMOSYNE_ID);
  });

  it('copies cards and conversations to memory.mnemosyne, checks counts, and leaves old records intact', async () => {
    const builtinStorage = createInMemoryStorage().forAdapter('memory.builtin');
    const builtin = createBuiltinMemory(builtinStorage, {
      graph: createMemoryGraphStorage(),
      conversations: createMemoryConversationStorage(),
    });

    const server = createFixtureMnemosyneServer();
    const key = server.issueKey('install-move', ['company', 'receptionist:studio']);
    const mnemosyne = createMnemosyneMemoryAdapter({
      scopeId: 'studio',
      client: server.connect('install-move', key),
      defaultLevel: 'receptionist:studio',
    });

    const contact = { contactId: 'contact-move-1', assurance: 'carrier_attested' as const };
    await builtin.put('card', { name: 'Sam Example', delivery: '14 May' }, { contact, provenance: 'summary' });
    const convInput = {
      conversationId: 'conv-move-1',
      startedAt: '2026-04-10T09:00:00Z',
      channel: 'phone',
      turns: [{ role: 'party' as const, text: 'My delivery date is 14 May.' }],
    };
    await builtin.putConversation?.(contact, convInput);

    const result = await moveMemoryRecords(
      {
        contactIds: [contact.contactId],
        conversations: [{ contactId: contact.contactId, input: convInput }],
        sourceMemory: builtin,
      },
      mnemosyne,
      { sourceReceptionistId: 'studio' },
    );

    expect(result).toEqual({
      cardsFound: 1,
      cardsCopied: 1,
      conversationsFound: 1,
      conversationsCopied: 1,
      countsMatch: true,
    });

    // Target has the card and conversation.
    expect(await mnemosyne.get('card', { contact })).toEqual({ name: 'Sam Example', delivery: '14 May' });
    const passages = (await mnemosyne.recall?.(contact, 'delivery date')) ?? [];
    expect(passages.length).toBe(1);

    // Source is untouched until the operator erases it.
    expect(await builtin.get('card', { contact })).toEqual({ name: 'Sam Example', delivery: '14 May' });
  });
});
