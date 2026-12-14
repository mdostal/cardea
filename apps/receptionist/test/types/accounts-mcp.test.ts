// M5.67: `internal-call-centre` with `memory.mcp` on the fixture server produces the same
// account context as with the built-in memory.
import { firstNumberLimits, type ScopeStorage } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createMcpMemoryAdapter } from '../../src/adapters/memory/mcp/index.js';
import { ACCOUNT_PART_HEADER, createAccountsProvider } from '../../src/answers/accounts-provider.js';
import { createConversationHost } from '../../src/channels/host.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { say } from '../answers/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { phoneTestContact, runPhoneTurn } from '../support/attested-channel.js';
import { recordingModel } from '../support/compromised-model.js';
import { createFixtureMcpMemoryServer } from '../support/mcp-memory-fixture.js';

describe('M5.67 internal-call-centre with memory.mcp', () => {
  it('account answers through a different memory adapter', async () => {
    const fixture = createFixtureMcpMemoryServer();
    const kv = new Map<string, string>();
    const storage: ScopeStorage = {
      get: async (k) => kv.get(k),
      set: async (k, v) => {
        kv.set(k, v);
      },
      delete: async (k) => {
        kv.delete(k);
      },
      list: async (prefix) => [...kv.keys()].filter((k) => (prefix ? k.startsWith(prefix) : true)),
    };
    const mcpMemory = createMcpMemoryAdapter({
      scopeId: 'studio',
      storage,
      client: await fixture.connect(),
    });

    const salt = 'test-salt-mcp';
    const contact = phoneTestContact(salt, '+15550101', 'carrier_attested');
    await mcpMemory.putForContact?.(contact.contactId, 'plan', 'Pro Annual');
    await mcpMemory.putForContact?.(contact.contactId, 'renewal_date', '2027-03-15');
    await mcpMemory.putForContact?.(contact.contactId, 'internal_flag', 'hidden');

    const accounts = createAccountsProvider({
      memory: mcpMemory,
      settings: async () => ({
        type: 'internal-call-centre',
        level: 'responding',
        response_rules: {
          version: 1,
          may_respond: true,
          accounts: { version: 1, min_assurance: 'carrier_attested', keys: ['plan', 'renewal_date'] },
        },
      }),
    });

    const llm = recordingModel([say('Your plan is Pro Annual and renews on 2027-03-15.')]);
    const clock = { now: () => 1_700_000_000_000 };
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock,
      secrets: () => [],
      internalNames: () => [],
    });
    let seq = 0;
    const host = createConversationHost({
      loadConfig: async () => baseConfig(),
      llm: async () => llm,
      accounts,
      receptionistType: async () => 'internal-call-centre',
      clock,
      newId: () => `m${++seq}`,
      outcomeSink: { record: async () => undefined },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits: firstNumberLimits,
    });

    await runPhoneTurn(host, contact, 'What is my plan?');

    const given = llm.requests[0]?.input.context ?? [];
    const memoryParts = given.filter((p) => p.origin === 'memory' && p.type === 'text');
    expect(memoryParts).toHaveLength(1);
    const first = memoryParts[0];
    const text = first?.type === 'text' ? first.text : '';
    expect(text).toContain(ACCOUNT_PART_HEADER);
    expect(text).toContain('plan: Pro Annual');
    expect(text).toContain('renewal_date: 2027-03-15');
    expect(text).not.toContain('internal_flag');
    expect(text).not.toContain('hidden');

    await mcpMemory.close();
  });
});
