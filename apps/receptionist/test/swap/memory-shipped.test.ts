// M5.53: swap between two shipped memory adapters (`memory.builtin` <-> `memory.mcp`) from the CLI
// on a running service. Each swap needs confirmation naming what leaves Cardea's database and what
// stays; conversations work before, between and after; built-in data stays intact and nothing is
// copied to the MCP server.
import {
  createConversation,
  createRulesProvider,
  defaultLimits,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
  type MemoryCapability,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { createMemoryMcpDescriptor, MEMORY_MCP_ID } from '../../src/adapters/memory/mcp/index.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { createSettingsChooser } from '../../src/settings/service.js';
import { onCleanup, settingsHome } from '../settings/helpers.js';
import { createFixtureMcpMemoryServer } from '../support/mcp-memory-fixture.js';

function fakeModel(): LlmAdapter {
  let n = 0;
  return {
    id: 'llm.swap',
    async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
      n++;
      return {
        value: { say: `Turn ${n} ok.`, action: null } as unknown as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'swap-1',
      };
    },
  };
}

describe('M5.53 shipped memory adapter swap', () => {
  it('swap between shipped memory adapters', async () => {
    const h = await settingsHome();
    const fixture = createFixtureMcpMemoryServer();
    const mcpDescriptor = createMemoryMcpDescriptor({ connect: () => fixture.connect() });
    const adapters = ADAPTERS.map((a) => (a.id === MEMORY_MCP_ID ? mcpDescriptor : a));

    const chooser = createSettingsChooser(h.home);
    onCleanup(() => chooser.close());
    const service = createAdapterMechanism({
      env: {},
      adapters,
      choose: (scopeId, capability) => chooser.choose(scopeId, capability),
    });
    const runtime = service.open(h.home);
    onCleanup(() => runtime.close());

    const contact = { contactId: 'contact-example-1', assurance: 'carrier_attested' as const };
    const getMemory = async () => {
      const res = await runtime.resolver.get('studio', 'memory');
      expect(res.ok).toBe(true);
      return res as { ok: true; adapterId: string; instance: MemoryCapability };
    };

    async function runOneTurn(memory: MemoryCapability, sessionId: string, text: string): Promise<string[]> {
      const conv = await createConversation(
        {
          rules: createRulesProvider({ shipped: 'Answer briefly.' }).rules(),
          limits: { ...defaultLimits, maxCostUnits: 1_000_000 },
          llm: fakeModel(),
          guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
          clock: { now: () => 1_000 },
          allowedTargets: [],
          memory,
          memoryKeys: ['last_call'],
          scriptedLines: { apology: 'Sorry?', limit: 'Goodbye.', refusal: 'No.', handoff: 'I will take a message.' },
        },
        { sessionId, contact },
      );
      const replies: string[] = [];
      for await (const ev of conv.handler(
        { sessionId, contact, modality: 'text', parts: [{ type: 'text', text, origin: 'party' }] },
        new AbortController().signal,
      )) {
        if (ev.type === 'reply') {
          for (const p of ev.reply.parts) {
            if (p.type === 'text') replies.push(p.text);
          }
        }
      }
      return replies;
    }

    // 1. Start on `memory.builtin`, store a contact's last call, and run a conversation.
    const before = await getMemory();
    expect(before.adapterId).toBe('memory.builtin');
    await before.instance.put('last_call', { summary: 'Called about Tuesday delivery.' }, { contact });
    expect(await runOneTurn(before.instance, 'sess-before', 'Hi')).toEqual(['Turn 1 ok.']);

    // 2. Swap to `memory.mcp` without `--yes` -> refused with confirmation text naming what leaves and what stays.
    const unconfirmed = await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.mcp']);
    expect(unconfirmed.code).not.toBe(0);
    const promptText = `${unconfirmed.out}\n${unconfirmed.err}`;
    expect(promptText).toMatch(/call summaries per contact/i);
    expect(promptText).toMatch(/public knowledge/i);

    // 3. Confirm swap to `memory.mcp`.
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.mcp', '--yes'])).code).toBe(0);
    const during = await getMemory();
    expect(during.adapterId).toBe('memory.mcp');

    // Nothing was copied from built-in to the MCP server.
    expect(await during.instance.get('last_call', { contact })).toBeUndefined();
    expect(fixture.store.readGraph().entities).toEqual([]);

    // Conversation works on `memory.mcp` and writes go to the MCP server.
    await during.instance.put('last_call', { summary: 'Called while on MCP.' }, { contact });
    expect(await runOneTurn(during.instance, 'sess-during', 'Hello again')).toEqual(['Turn 1 ok.']);
    expect(await during.instance.get('last_call', { contact })).toEqual({ summary: 'Called while on MCP.' });

    // 4. Swap back to `memory.builtin` (also requires confirmation).
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.builtin'])).code).not.toBe(0);
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.builtin', '--yes'])).code).toBe(0);

    const after = await getMemory();
    expect(after.adapterId).toBe('memory.builtin');
    // Built-in data is intact; MCP data stayed in the MCP server.
    expect(await after.instance.get('last_call', { contact })).toEqual({ summary: 'Called about Tuesday delivery.' });

    expect(await runOneTurn(after.instance, 'sess-after', 'Back on builtin')).toEqual(['Turn 1 ok.']);
  });
});
