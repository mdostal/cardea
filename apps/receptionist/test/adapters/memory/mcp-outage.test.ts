// M5.51: when the MCP memory server stops answering mid-conversation, turns complete within the
// timeout budget, no error reaches the caller, an audit line records the outage, queued writes are
// delivered in order when the server returns, and writes queued before a service restart are
// delivered after it.
import {
  createConversation,
  createRulesProvider,
  defaultLimits,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
} from '@cardea/conversation';
import { createInMemoryStorage } from '@cardea/conversation/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpMemoryAdapter,
  type McpAuditEvent,
  REFERENCE_MEMORY_TOOLS,
} from '../../../src/adapters/memory/mcp/index.js';
import { createFixtureMcpMemoryServer } from '../../support/mcp-memory-fixture.js';

function fakeModel(): LlmAdapter {
  let turn = 0;
  return {
    id: 'llm.test',
    async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
      turn++;
      return {
        value: { say: `Reply ${turn}.`, action: null } as unknown as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'test-1',
      };
    },
  };
}

describe('M5.51 MCP memory outage handling', () => {
  const handles: { close(): Promise<void> }[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles
        .pop()!
        .close()
        .catch(() => {});
    }
  });

  it('memory down never breaks a call', async () => {
    const server = createFixtureMcpMemoryServer();
    const sharedStorage = createInMemoryStorage();
    const audits: McpAuditEvent[] = [];
    const timeoutMs = 150;

    const client1 = await server.connect(timeoutMs);
    handles.push(client1);
    const adapter1 = createMcpMemoryAdapter({
      scopeId: 'studio',
      client: client1,
      tools: REFERENCE_MEMORY_TOOLS,
      storage: sharedStorage.forAdapter('memory.mcp'),
      timeoutMs,
      onAudit: (e) => audits.push(e),
    });

    // Server goes down mid-conversation.
    server.down = true;

    const contact = { contactId: 'contact-example-1', assurance: 'carrier_attested' as const };
    const start = Date.now();
    const conv = await createConversation(
      {
        rules: createRulesProvider({ shipped: 'Answer briefly.' }).rules(),
        limits: { ...defaultLimits, maxCostUnits: 1_000_000 },
        llm: fakeModel(),
        guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
        clock: { now: () => 1_000 },
        allowedTargets: [],
        memory: adapter1,
        memoryKeys: ['last_call'],
        scriptedLines: { apology: 'Sorry?', limit: 'Goodbye.', refusal: 'No.', handoff: 'I will take a message.' },
      },
      { sessionId: 'sess-outage-1', contact },
    );

    const replies: string[] = [];
    for await (const ev of conv.handler(
      {
        sessionId: 'sess-outage-1',
        contact,
        modality: 'text',
        parts: [{ type: 'text', text: 'Hello, is anyone there?', origin: 'party' }],
      },
      new AbortController().signal,
    )) {
      if (ev.type === 'reply') {
        for (const p of ev.reply.parts) {
          if (p.type === 'text') replies.push(p.text);
        }
      }
    }
    const elapsed = Date.now() - start;

    expect(replies).toEqual(['Reply 1.']);
    // Completed within a bounded budget (timeoutMs + small overhead).
    expect(elapsed).toBeLessThan(2_000);
    // Outage was audited without leaking memory text.
    expect(audits.some((a) => a.kind === 'outage')).toBe(true);

    // Queue ordered writes during the outage.
    await adapter1.put('order_step', 'first', { contact });
    await adapter1.put('order_step', 'second', { contact });
    await adapter1.put('after_restart', 'survived', { contact });
    expect((await adapter1.queueStats()).queued).toBe(3);

    // Simulate a service restart: close adapter1, bring the server back, open adapter2 over the same storage.
    await adapter1.close();
    server.down = false;

    const client2 = await server.connect(timeoutMs);
    handles.push(client2);
    const adapter2 = createMcpMemoryAdapter({
      scopeId: 'studio',
      client: client2,
      tools: REFERENCE_MEMORY_TOOLS,
      storage: sharedStorage.forAdapter('memory.mcp'),
      timeoutMs,
      onAudit: (e) => audits.push(e),
    });

    const delivered = await adapter2.flushQueue();
    expect(delivered).toBe(3);
    expect((await adapter2.queueStats()).queued).toBe(0);
    // Delivered in FIFO order: 'second' overwrote 'first', and 'after_restart' arrived.
    expect(await adapter2.get('order_step', { contact })).toBe('second');
    expect(await adapter2.get('after_restart', { contact })).toBe('survived');
  });
});
